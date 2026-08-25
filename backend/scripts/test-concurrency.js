const { Client } = require('pg');
require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });

const API_URL = `http://localhost:${process.env.PORT || 5000}/api`;

async function cleanupAndTest() {
  console.log('--- Concurrency Test Running ---');
  
  // 1. Clean up existing subscriptions for user 1 in Postgres
  const client = new Client({
    user: process.env.PG_USER,
    host: process.env.PG_HOST,
    database: process.env.PG_DATABASE,
    password: process.env.PG_PASSWORD,
    port: parseInt(process.env.PG_PORT || '5432'),
  });

  try {
    await client.connect();
    console.log('Connected to PostgreSQL for cleanup...');
    await client.query('DELETE FROM subscriptions WHERE user_id = 1');
    console.log('Cleaned up subscriptions for user ID 1.');
  } catch (error) {
    console.error('Failed to clean up database:', error);
    process.exit(1);
  } finally {
    await client.end();
  }

  // 2. Fire 2 subscription requests concurrently at the same time
  const payload = {
    userId: 1,
    startDate: '2026-09-01',
    endDate: '2026-09-30'
  };

  console.log('Sending 2 concurrent subscription requests for User 1...');
  
  const makeRequest = async (id) => {
    const start = Date.now();
    try {
      const response = await fetch(`${API_URL}/subscriptions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      const data = await response.json();
      const end = Date.now();
      return {
        id,
        status: response.status,
        data,
        duration: end - start,
      };
    } catch (err) {
      return {
        id,
        status: 'ERROR',
        error: err.message,
        duration: Date.now() - start,
      };
    }
  };

  // Launch requests simultaneously
  const results = await Promise.all([
    makeRequest(1),
    makeRequest(2)
  ]);

  console.log('\n--- Results ---');
  results.forEach(res => {
    console.log(`Request #${res.id}:`);
    console.log(`  Duration: ${res.duration}ms`);
    console.log(`  HTTP Status: ${res.status}`);
    console.log(`  Response:`, JSON.stringify(res.data, null, 2));
    console.log('----------------');
  });

  // Verify DB count
  const checkClient = new Client({
    user: process.env.PG_USER,
    host: process.env.PG_HOST,
    database: process.env.PG_DATABASE,
    password: process.env.PG_PASSWORD,
    port: parseInt(process.env.PG_PORT || '5432'),
  });

  try {
    await checkClient.connect();
    const { rows } = await checkClient.query('SELECT COUNT(*) FROM subscriptions WHERE user_id = 1');
    const count = parseInt(rows[0].count);
    console.log(`Verification: Number of subscriptions created in PostgreSQL: ${count}`);
    if (count === 1) {
      console.log('SUCCESS: Exactly ONE subscription was created. Overlapping subscriptions prevented!');
    } else {
      console.error(`FAILURE: Expected 1 subscription, found ${count}!`);
    }
  } catch (error) {
    console.error('Error verifying database:', error);
  } finally {
    await checkClient.end();
  }
}

cleanupAndTest();
