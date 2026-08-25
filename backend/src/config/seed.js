const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
require('dotenv').config({ path: require('path').resolve(__dirname, '../../.env') });

const pool = new Pool({
  user: process.env.PG_USER,
  host: process.env.PG_HOST,
  database: process.env.PG_DATABASE,
  password: process.env.PG_PASSWORD,
  port: parseInt(process.env.PG_PORT || '5432'),
});

async function runSeed() {
  console.log('--- Initializing database migration and seeding ---');
  
  const client = await pool.connect();
  
  try {
    // 1. Drop existing tables to ensure clean schema rebuild
    console.log('Dropping existing tables if any...');
    await client.query('DROP TABLE IF EXISTS subscriptions CASCADE;');
    await client.query('DROP TABLE IF EXISTS users CASCADE;');

    // 2. Re-create users table with password_hash
    console.log('Creating users table with password_hash...');
    await client.query(`
      CREATE TABLE users (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        email VARCHAR(255) UNIQUE NOT NULL,
        password_hash VARCHAR(255) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // 3. Re-create subscriptions table
    console.log('Creating subscriptions table...');
    await client.query(`
      CREATE TABLE subscriptions (
        id SERIAL PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        start_date DATE NOT NULL,
        end_date DATE NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT check_dates CHECK (start_date <= end_date)
      );
    `);

    // 4. Create performance indexes
    console.log('Creating database indexes on subscriptions table...');
    await client.query('CREATE INDEX idx_subscriptions_user_id ON subscriptions(user_id);');
    await client.query('CREATE INDEX idx_subscriptions_dates ON subscriptions(start_date, end_date);');

    // 5. Generate hashed password and seed users
    const defaultPassword = 'password123';
    console.log(`Hashing default password "${defaultPassword}" using bcrypt...`);
    const hashedPassword = bcrypt.hashSync(defaultPassword, 10);

    console.log('Seeding users...');
    const seedQuery = `
      INSERT INTO users (name, email, password_hash) VALUES
      ($1, $2, $3),
      ($4, $5, $6),
      ($7, $8, $9);
    `;
    await client.query(seedQuery, [
      'Alice Smith', 'alice@example.com', hashedPassword,
      'Bob Jones', 'bob@example.com', hashedPassword,
      'Charlie Brown', 'charlie@example.com', hashedPassword
    ]);

    console.log('Database initialized and seeded successfully!');
  } catch (error) {
    console.error('Error during database initialization:', error);
    process.exit(1);
  } finally {
    client.release();
    await pool.end();
  }
}

runSeed();
