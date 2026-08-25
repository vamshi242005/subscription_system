const redisClient = require('../config/redis');
const Log = require('../models/Log');

const LIMIT = 5; // max 5 attempts
const WINDOW_SECONDS = 60; // per 1 minute

const subscriptionRateLimiter = async (req, res, next) => {
  // Use user ID from JWT if authenticated, fallback to IP address
  const identifier = req.user ? req.user.id : req.ip;
  const rateKey = `rate_limit:subscriptions:${identifier}`;

  // If Redis is not connected, log and fail-open (allow request to proceed, Postgres handles overlap safety)
  if (!redisClient.isOpen) {
    console.warn('Redis client is not open. Rate limiter bypassed (fail-open).');
    return next();
  }

  try {
    const currentVal = await redisClient.get(rateKey);
    const count = currentVal ? parseInt(currentVal) : 0;

    if (count >= LIMIT) {
      // Log rate-limiting violation to MongoDB
      try {
        await Log.create({
          userId: req.user ? req.user.id : 0,
          action: 'RATE_LIMIT_VIOLATION',
          status: 'FAILED',
          reason: 'RATE_LIMIT_EXCEEDED',
          details: {
            ip: req.ip,
            limit: LIMIT,
            windowSeconds: WINDOW_SECONDS,
          },
        });
      } catch (logErr) {
        console.error('Failed to log rate limit violation to MongoDB:', logErr);
      }

      return res.status(429).json({
        error: 'Too many subscription attempts. Please try again after 60 seconds.',
        concurrencyCode: 'RATE_LIMIT_EXCEEDED',
      });
    }

    // Increment count
    const newCount = await redisClient.incr(rateKey);
    if (newCount === 1) {
      // Set TTL on the first request in the window
      await redisClient.expire(rateKey, WINDOW_SECONDS);
    }

    next();
  } catch (error) {
    console.error('Rate limiting error (Redis error):', error);
    // Fail-open: allow request to proceed if Redis fails during transaction
    next();
  }
};

module.exports = subscriptionRateLimiter;
