const db = require('../config/db');
const redisClient = require('../config/redis');
const Log = require('../models/Log');
const { acquireLock, releaseLock } = require('../utils/lock');

// Helper to log actions to MongoDB audit trails
const writeAuditLog = async (userId, action, startDate, endDate, status, reason, details) => {
  try {
    await Log.create({
      userId: userId || 0,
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

// Strict Date string validation (YYYY-MM-DD)
const isValidDateStr = (dateStr) => {
  if (!dateStr || typeof dateStr !== 'string') return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  
  const tempDate = new Date(dateStr);
  if (isNaN(tempDate.getTime())) return false;
  
  // Ensure the date components match the input exactly (prevent 2026-02-31 converting to 2026-03-03)
  const [year, month, day] = dateStr.split('-').map(Number);
  return (
    tempDate.getUTCFullYear() === year &&
    tempDate.getUTCMonth() + 1 === month &&
    tempDate.getUTCDate() === day
  );
};

/**
 * Get all seed users (Public endpoint for demo selection)
 */
const getUsers = async (req, res) => {
  try {
    const { rows } = await db.query('SELECT id, name, email FROM users ORDER BY id ASC');
    res.json(rows);
  } catch (error) {
    console.error('Error fetching users:', error);
    res.status(500).json({ error: 'Failed to fetch users' });
  }
};

/**
 * Get recent activity logs from MongoDB (Public for dashboard visibility)
 */
const getLogs = async (req, res) => {
  try {
    const logs = await Log.find().sort({ timestamp: -1 }).limit(30);
    res.json(logs);
  } catch (error) {
    console.error('Error fetching logs:', error);
    res.status(500).json({ error: 'Failed to fetch audit logs' });
  }
};

/**
 * Get all subscriptions of the authenticated user
 */
const getUserSubscriptions = async (req, res) => {
  const userId = req.user.id; // Taken securely from JWT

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
 * Get the authenticated user's active subscription (incorporates Redis caching)
 */
const getActiveSubscription = async (req, res) => {
  const userId = req.user.id; // Taken securely from JWT
  const cacheKey = `cache:subscription:user:${userId}`;

  try {
    // 1. Try fetching from Redis Cache
    if (redisClient.isOpen) {
      try {
        const cachedData = await redisClient.get(cacheKey);
        if (cachedData) {
          const activeSub = JSON.parse(cachedData);
          writeAuditLog(userId, 'FETCH_ACTIVE_CACHE', null, null, 'SUCCESS', 'NONE', { cached: true });
          return res.json({ subscription: activeSub, source: 'cache' });
        }
      } catch (cacheErr) {
        console.error('Redis cache get error (fail-open to DB):', cacheErr);
      }
    }

    // 2. Cache Miss / Redis Down: Query PostgreSQL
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
    if (redisClient.isOpen) {
      try {
        if (activeSub) {
          await redisClient.set(cacheKey, JSON.stringify(activeSub), { EX: 3600 });
        } else {
          await redisClient.set(cacheKey, JSON.stringify(null), { EX: 60 });
        }
      } catch (cacheErr) {
        console.error('Redis cache set error:', cacheErr);
      }
    }

    writeAuditLog(userId, 'FETCH_ACTIVE_DB', null, null, 'SUCCESS', 'NONE', { cached: false, found: !!activeSub });
    return res.json({ subscription: activeSub, source: 'database' });
  } catch (error) {
    console.error('Error fetching active subscription:', error);
    res.status(500).json({ error: 'Failed to fetch active subscription' });
  }
};

/**
 * Create a new subscription for the authenticated user
 * Concurrency protected by Redis Distributed Lock + PostgreSQL Row-level locking
 */
const createSubscription = async (req, res) => {
  const userId = req.user.id; // Securely map from JWT context
  const { startDate, endDate } = req.body;

  // 1. Inputs Validation
  if (!startDate || !endDate) {
    return res.status(400).json({ error: 'Missing required fields: startDate and endDate' });
  }

  if (!isValidDateStr(startDate) || !isValidDateStr(endDate)) {
    return res.status(400).json({ error: 'Dates must be valid calendar dates in YYYY-MM-DD format.' });
  }

  const sDate = new Date(startDate);
  const eDate = new Date(endDate);

  if (sDate > eDate) {
    return res.status(400).json({ error: 'Start date cannot be after end date.' });
  }

  // Optional check: restrict subscriptions starting in the far past (e.g. more than 30 days ago)
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const minStartDate = new Date(today);
  minStartDate.setDate(minStartDate.getDate() - 30);
  if (sDate < minStartDate) {
    return res.status(400).json({ error: 'Cannot backdate subscriptions more than 30 days in the past.' });
  }

  // Log creation attempt in MongoDB
  await writeAuditLog(userId, 'CREATE_ATTEMPT', startDate, endDate, 'PENDING', 'NONE', { ip: req.ip });

  // 2. Acquire Redis Distributed Lock (protection against double-clicks/duplicate API hits)
  let lockToken = null;
  if (redisClient.isOpen) {
    lockToken = await acquireLock(userId, 5000); // 5s TTL
    if (!lockToken) {
      await writeAuditLog(userId, 'CREATE_FAILURE_LOCK', startDate, endDate, 'FAILED', 'CONCURRENCY_LOCK', {
        message: 'Redis distributed lock was active, request rejected.',
      });
      return res.status(429).json({
        error: 'Another subscription action is currently in progress for this account. Please wait.',
        concurrencyCode: 'REDIS_LOCK_ACTIVE',
      });
    }
  } else {
    console.warn('Redis is down. Proceeding without Redis Distributed Lock (Postgres locking active).');
  }

  const pool = db.getPool();
  const pgClient = await pool.connect();

  try {
    // 3. Start PostgreSQL Transaction
    await pgClient.query('BEGIN');

    // 4. Acquire Row-level lock on the user row.
    // Serializes all subscription creations/updates for this specific user.
    const userLockResult = await pgClient.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
    if (userLockResult.rows.length === 0) {
      throw new Error(`User ID ${userId} not found`);
    }

    // 5. Overlap Verification
    const overlapQuery = `
      SELECT id, start_date::text, end_date::text 
      FROM subscriptions 
      WHERE user_id = $1 
        AND start_date <= $3 
        AND end_date >= $2
    `;
    const overlapResult = await pgClient.query(overlapQuery, [userId, startDate, endDate]);

    if (overlapResult.rows.length > 0) {
      const overlappingSub = overlapResult.rows[0];
      // Overlap detected: rollback transaction
      await pgClient.query('ROLLBACK');
      
      await writeAuditLog(userId, 'CREATE_FAILURE_OVERLAP', startDate, endDate, 'FAILED', 'OVERLAP', {
        overlappingSubscription: overlappingSub,
      });

      return res.status(409).json({
        error: `Subscription overlaps with an existing subscription (${overlappingSub.start_date} to ${overlappingSub.end_date}).`,
        concurrencyCode: 'OVERLAP_DETECTED',
        overlappingSubscription: overlappingSub,
      });
    }

    // 6. Create Subscription
    const insertQuery = `
      INSERT INTO subscriptions (user_id, start_date, end_date) 
      VALUES ($1, $2, $3) 
      RETURNING id, user_id, start_date::text, end_date::text, created_at
    `;
    const insertResult = await pgClient.query(insertQuery, [userId, startDate, endDate]);
    const newSubscription = insertResult.rows[0];

    // 7. Commit Transaction
    await pgClient.query('COMMIT');

    // 8. Invalidate Active Subscription Cache in Redis
    if (redisClient.isOpen) {
      const cacheKey = `cache:subscription:user:${userId}`;
      await redisClient.del(cacheKey);
    }

    // Audit Success
    await writeAuditLog(userId, 'CREATE_SUCCESS', startDate, endDate, 'SUCCESS', 'NONE', {
      subscriptionId: newSubscription.id,
    });

    return res.status(201).json({
      message: 'Subscription created successfully!',
      subscription: newSubscription,
    });

  } catch (error) {
    // Rollback on database or system error
    try {
      await pgClient.query('ROLLBACK');
    } catch (rbErr) {
      console.error('Rollback error:', rbErr);
    }

    console.error('Error creating subscription:', error);

    await writeAuditLog(userId, 'CREATE_FAILURE_ERROR', startDate, endDate, 'FAILED', 'SYSTEM_ERROR', {
      error: error.message,
    });

    return res.status(500).json({ error: 'Internal server error during subscription creation.' });

  } finally {
    // Release pg client back to pool
    pgClient.release();

    // 9. Always release the Redis lock
    if (redisClient.isOpen && lockToken) {
      await releaseLock(userId, lockToken);
    }
  }
};

module.exports = {
  getUsers,
  getLogs,
  getUserSubscriptions,
  getActiveSubscription,
  createSubscription,
};
