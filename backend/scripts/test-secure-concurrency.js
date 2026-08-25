const { Client } = require('pg');
require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });

const API_URL = `http://localhost:${process.env.PORT || 5000}/api`;

async function runVerification() {
  console.log('=== STARTING SECURITY & CONCURRENCY VERIFICATION ===\n');

  // 1. PostgreSQL Cleanup
  const pgClient = new Client({
    user: process.env.PG_USER,
    host: process.env.PG_HOST,
    database: process.env.PG_DATABASE,
    password: process.env.PG_PASSWORD,
    port: parseInt(process.env.PG_PORT || '5432'),
  });

  try {
    await pgClient.connect();
    console.log('[PG] Connected for database cleanup...');
    await pgClient.query('DELETE FROM subscriptions WHERE user_id = 1;');
    console.log('[PG] Cleaned up subscriptions for User ID 1.\n');
  } catch (error) {
    console.error('[PG] Cleanup error:', error);
    process.exit(1);
  } finally {
    await pgClient.end();
  }

  // 2. Authentication Login (Retrieve JWT)
  console.log('[Auth] Authenticating as Alice (alice@example.com)...');
  let token = '';
  try {
    const authRes = await fetch(`${API_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com', password: 'password123' })
    });
    
    if (!authRes.ok) {
      const errData = await authRes.json();
      throw new Error(errData.error || 'Failed to authenticate');
    }

    const authData = await authRes.json();
    token = authData.token;
    console.log('[Auth] Login successful. JWT token received.\n');
  } catch (error) {
    console.error('[Auth] Error logging in:', error.message);
    process.exit(1);
  }

  // 3. Test Concurrency (Simultaneous requests)
  console.log('[Lock] Testing concurrency (double-click simulator) with JWT...');
  const payload = {
    startDate: '2026-10-01',
    endDate: '2026-10-31'
  };

  const makeAuthenticatedRequest = async (reqId) => {
    try {
      const start = Date.now();
      const res = await fetch(`${API_URL}/subscriptions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      return {
        reqId,
        status: res.status,
        data,
        duration: Date.now() - start
      };
    } catch (err) {
      return { reqId, status: 'ERROR', error: err.message };
    }
  };

  // Run 2 requests in parallel
  const [res1, res2] = await Promise.all([
    makeAuthenticatedRequest(1),
    makeAuthenticatedRequest(2)
  ]);

  console.log('--- Concurrency Results ---');
  [res1, res2].forEach(r => {
    console.log(`Request #${r.reqId}: HTTP Status ${r.status}`);
    console.log(`Response:`, JSON.stringify(r.data));
  });
  console.log('---------------------------\n');

  // Verify database count for Concurrency
  const verifyClient = new Client({
    user: process.env.PG_USER,
    host: process.env.PG_HOST,
    database: process.env.PG_DATABASE,
    password: process.env.PG_PASSWORD,
    port: parseInt(process.env.PG_PORT || '5432'),
  });
  try {
    await verifyClient.connect();
    const { rows } = await verifyClient.query('SELECT COUNT(*) FROM subscriptions WHERE user_id = 1;');
    console.log(`[PG] Subscriptions count in PostgreSQL: ${rows[0].count} (Expected: 1)`);
    if (parseInt(rows[0].count) === 1) {
      console.log('[Lock] SUCCESS: Exactly 1 subscription created! Overlap prevented.\n');
    } else {
      console.error('[Lock] FAILURE: Multiple subscriptions created!\n');
    }
  } catch (error) {
    console.error('[PG] Verification query failed:', error);
  } finally {
    await verifyClient.end();
  }

  // 4. Test Rate-Limiting (Spamming requests)
  console.log('[RateLimit] Testing rate-limiting by spamming 8 write requests in a loop...');
  const rateLimitPayload = {
    startDate: '2026-11-01',
    endDate: '2026-11-15'
  };

  const results = [];
  for (let i = 1; i <= 8; i++) {
    // We modify the dates slightly so they don't trigger overlap conflict (409) or we just see if rate limiting triggers first.
    // If rate limiting triggers, it returns 429. If not, it will return 201 or 409. 
    // A 429 means the rate limiter intercepted the request!
    // Let's modify the dates so they don't overlap:
    const startD = `2026-11-${String(i*2).padStart(2, '0')}`;
    const endD = `2026-11-${String(i*2 + 1).padStart(2, '0')}`;
    
    try {
      const res = await fetch(`${API_URL}/subscriptions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ startDate: startD, endDate: endD })
      });
      const data = await res.json();
      results.push({ attempt: i, status: res.status, data });
    } catch (err) {
      results.push({ attempt: i, status: 'ERROR', error: err.message });
    }
  }

  console.log('--- Rate Limit Results ---');
  results.forEach(r => {
    console.log(`Attempt #${r.attempt}: HTTP Status ${r.status} -> ${r.data.error || r.data.message}`);
  });
  console.log('---------------------------\n');

  const rateLimitedAttempts = results.filter(r => r.status === 429);
  if (rateLimitedAttempts.length > 0) {
    console.log(`[RateLimit] SUCCESS: Rate limiter active! Blocked ${rateLimitedAttempts.length} requests with HTTP 429.`);
  } else {
    console.error('[RateLimit] FAILURE: No requests were rate limited!');
  }
}

runVerification();
