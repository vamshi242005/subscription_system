const db = require('../config/db');
const redisClient = require('../config/redis');
const Log = require('../models/Log');
const { acquireLock, releaseLock } = require('../utils/lock');

// Helper to log actions to MongoDB audit trails
const writeAuditLog = async (userId, action, startDate, endDate, status, reason, details) => {
  try {
    await Log.create({
      userId,
      action,
      startDate: startDate ? new Date(startDate) : null,
      endDate: endDate ? new Date(endDate) : null,
      status,
      reason,
      details,
    });
  } catch (err) {
    console.error('Failed to write audit log to MongoDB:', err);
  }
};

/**
 * Get all seed users
 */
const getUsers = async (req, res) => {
  try {
    const { rows } = await db.query('SELECT * FROM users ORDER BY id ASC');
    res.json(rows);
  } catch (error) {
    console.error('Error fetching users:', error);
    res.status(500).json({ error: 'Failed to fetch users' });
  }
};

/**
 * Get recent activity logs from MongoDB
 */
const getLogs = async (req, res) => {
  try {
    const logs = await Log.find().sort({ timestamp: -1 }).limit(50);
    res.json(logs);
  } catch (error) {
    console.error('Error fetching logs:', error);
    res.status(500).json({ error: 'Failed to fetch audit logs' });
  }
};

/**
 * Get all subscriptions of a user
 */
const getUserSubscriptions = async (req, res) => {
  const userId = parseInt(req.params.userId);
  if (isNaN(userId)) {
    return res.status(400).json({ error: 'Invalid user ID' });
  }

  try {
    const { rows } = await db.query(
      'SELECT id, start_date::text, end_date::text, created_at FROM subscriptions WHERE user_id = $1 ORDER BY start_date DESC',
      [userId]
    );
    res.json(rows);
  } catch (error) {
    console.error('Error fetching user subscriptions:', error);
    res.status(500).json({ error: 'Failed to fetch subscriptions' });
  }
};

/**
 * Get a user's active subscription (incorporates Redis caching)
 */
const getActiveSubscription = async (req, res) => {
  const userId = parseInt(req.params.userId);
  if (isNaN(userId)) {
    return res.status(400).json({ error: 'Invalid user ID' });
  }

  const cacheKey = `cache:subscription:user:${userId}`;

  try {
    // 1. Try fetching from Redis Cache
    const cachedData = await redisClient.get(cacheKey);
    if (cachedData) {
      const activeSub = JSON.parse(cachedData);
      // Log fetch from cache (non-blocking audit log)
      writeAuditLog(userId, 'FETCH_ACTIVE_CACHE', null, null, 'SUCCESS', 'NONE', { cached: true });
      return res.json({ subscription: activeSub, source: 'cache' });
    }

    // 2. Cache Miss: Query PostgreSQL
    // Find subscription that includes today's date
    const today = new Date().toISOString().split('T')[0];
    const queryText = `
      SELECT id, start_date::text, end_date::text, created_at 
      FROM subscriptions 
      WHERE user_id = $1 
        AND $2 BETWEEN start_date AND end_date 
      LIMIT 1
    `;
    const { rows } = await db.query(queryText, [userId, today]);
    const activeSub = rows.length > 0 ? rows[0] : null;

    // 3. Populate Redis Cache
    // If found, cache it for 1 hour. If not found, cache "null" for 60 seconds to prevent DB dogpiling
    if (activeSub) {
      await redisClient.set(cacheKey, JSON.stringify(activeSub), { EX: 3600 });
    } else {
      await redisClient.set(cacheKey, JSON.stringify(null), { EX: 60 });
    }

    writeAuditLog(userId, 'FETCH_ACTIVE_DB', null, null, 'SUCCESS', 'NONE', { cached: false, found: !!activeSub });
    return res.json({ subscription: activeSub, source: 'database' });
  } catch (error) {
    console.error('Error fetching active subscription:', error);
    res.status(500).json({ error: 'Failed to fetch active subscription' });
  }
};

/**
 * Create a new subscription
 * Handles concurrency safety with Redis Distributed Locks & Postgres Row-level locking
 */
const createSubscription = async (req, res) => {
  const { userId, startDate, endDate } = req.body;

  if (!userId || !startDate || !endDate) {
    return res.status(400).json({ error: 'Missing required fields: userId, startDate, endDate' });
  }

  const userInt = parseInt(userId);
  if (isNaN(userInt)) {
    return res.status(400).json({ error: 'Invalid user ID' });
  }

  // Validate dates order
  if (new Date(startDate) > new Date(endDate)) {
    return res.status(400).json({ error: 'Start date cannot be after end date' });
  }

  // Log creation attempt in MongoDB
  await writeAuditLog(userInt, 'CREATE_ATTEMPT', startDate, endDate, 'PENDING', 'NONE', { ip: req.ip });

  // 1. Acquire Redis Distributed Lock (protects against concurrent API hits like double-clicks)
  const lockToken = await acquireLock(userInt, 5000); // 5-second TTL
  
  if (!lockToken) {
    // Conflict: Lock already exists
    await writeAuditLog(userInt, 'CREATE_FAILURE_LOCK', startDate, endDate, 'FAILED', 'CONCURRENCY_LOCK', {
      message: 'Redis distributed lock was active, request rejected.',
    });
    return res.status(429).json({
      error: 'Another subscription action is currently in progress for this user. Please try again.',
      concurrencyCode: 'REDIS_LOCK_ACTIVE',
    });
  }

  const pool = db.getPool();
  const pgClient = await pool.connect();

  try {
    // 2. Start PostgreSQL Transaction
    await pgClient.query('BEGIN');

    // 3. Acquire Row-level lock on the user row.
    // This blocks any other transactions trying to create/modify subscriptions for this user ID.
    const userLockResult = await pgClient.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userInt]);
    if (userLockResult.rows.length === 0) {
      throw new Error(`User ID ${userInt} not found`);
    }

    // 4. Overlap Verification
    // Overlap math: S_new <= E_exist AND E_new >= S_exist
    const overlapQuery = `
      SELECT id, start_date::text, end_date::text 
      FROM subscriptions 
      WHERE user_id = $1 
        AND start_date <= $3 
        AND end_date >= $2
    `;
    const overlapResult = await pgClient.query(overlapQuery, [userInt, startDate, endDate]);

    if (overlapResult.rows.length > 0) {
      const overlappingSub = overlapResult.rows[0];
      // Overlap detected: rollback transaction
      await pgClient.query('ROLLBACK');
      
      await writeAuditLog(userInt, 'CREATE_FAILURE_OVERLAP', startDate, endDate, 'FAILED', 'OVERLAP', {
        overlappingSubscription: overlappingSub,
      });

      return res.status(409).json({
        error: `Subscription overlaps with an existing subscription (${overlappingSub.start_date} to ${overlappingSub.end_date}).`,
        concurrencyCode: 'OVERLAP_DETECTED',
        overlappingSubscription: overlappingSub,
      });
    }

    // 5. Create Subscription
    const insertQuery = `
      INSERT INTO subscriptions (user_id, start_date, end_date) 
      VALUES ($1, $2, $3) 
      RETURNING id, user_id, start_date::text, end_date::text, created_at
    `;
    const insertResult = await pgClient.query(insertQuery, [userInt, startDate, endDate]);
    const newSubscription = insertResult.rows[0];

    // 6. Commit Transaction
    await pgClient.query('COMMIT');

    // 7. Invalidate Active Subscription Cache in Redis
    const cacheKey = `cache:subscription:user:${userInt}`;
    await redisClient.del(cacheKey);

    // Audit Success
    await writeAuditLog(userInt, 'CREATE_SUCCESS', startDate, endDate, 'SUCCESS', 'NONE', {
      subscriptionId: newSubscription.id,
    });

    return res.status(201).json({
      message: 'Subscription created successfully!',
      subscription: newSubscription,
    });

  } catch (error) {
    // Rollback on any system error
    try {
      await pgClient.query('ROLLBACK');
    } catch (rbErr) {
      console.error('Rollback error:', rbErr);
    }

    console.error('Error creating subscription:', error);

    await writeAuditLog(userInt, 'CREATE_FAILURE_ERROR', startDate, endDate, 'FAILED', 'SYSTEM_ERROR', {
      error: error.message,
    });

    return res.status(500).json({ error: error.message || 'Internal server error during subscription creation.' });

  } finally {
    // Release pg client back to pool
    pgClient.release();

    // 8. Always release the Redis lock
    await releaseLock(userInt, lockToken);
  }
};

module.exports = {
  getUsers,
  getLogs,
  getUserSubscriptions,
  getActiveSubscription,
  createSubscription,
};
