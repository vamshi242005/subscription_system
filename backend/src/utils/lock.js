const redisClient = require('../config/redis');

/**
 * Attempts to acquire a distributed lock for a specific user.
 * @param {string|number} userId - The ID of the user.
 * @param {number} ttlMs - Lock expiry time in milliseconds (default 5000ms).
 * @returns {Promise<string|null>} - Returns the lock token if successful, null otherwise.
 */
async function acquireLock(userId, ttlMs = 5000) {
  const lockKey = `lock:subscription:user:${userId}`;
  const token = Math.random().toString(36).substring(2) + Date.now().toString();
  
  try {
    // In redis v4, set with options NX: true, PX: ttlMs returns 'OK' on success, or null on failure
    const result = await redisClient.set(lockKey, token, {
      NX: true,
      PX: ttlMs,
    });
    
    if (result === 'OK') {
      return token;
    }
    return null;
  } catch (error) {
    console.error('Redis lock acquisition failed:', error);
    return null;
  }
}

/**
 * Releases a distributed lock using a Lua script to guarantee atomicity.
 * @param {string|number} userId - The ID of the user.
 * @param {string} token - The unique token generated during lock acquisition.
 * @returns {Promise<boolean>} - True if the lock was successfully released, false otherwise.
 */
async function releaseLock(userId, token) {
  const lockKey = `lock:subscription:user:${userId}`;
  
  // Lua script ensures we only release the lock if the stored token matches our token
  const luaScript = `
    if redis.call("get", KEYS[1]) == ARGV[1] then
      return redis.call("del", KEYS[1])
    else
      return 0
    end
  `;
  
  try {
    const result = await redisClient.eval(luaScript, {
      keys: [lockKey],
      arguments: [token],
    });
    return result === 1;
  } catch (error) {
    console.error('Redis lock release failed:', error);
    return false;
  }
}

module.exports = {
  acquireLock,
  releaseLock,
};
