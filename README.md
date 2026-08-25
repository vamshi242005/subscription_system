# Concurrency-Safe Subscription System

A full-stack, concurrency-safe subscription system built to demonstrate robust double-click protection and overlap prevention. 

The system guarantees that only one active subscription can exist for a user at any time, and that overlapping subscriptions can never be created even under high concurrent load (e.g. double clicks or simultaneous multi-tab form submission).

## 🚀 Tech Stack
- **Frontend**: React.js (Vite)
- **Backend**: Node.js, Express.js
- **Primary Database**: PostgreSQL (for core transactions: users, subscriptions)
- **Secondary Database**: MongoDB (for unstructured write-heavy audit logs and history)
- **Cache/In-Memory Layer**: Redis (for distributed locking and active subscription caching)

---

## 🔒 Concurrency Design

The system implements defense-in-depth to guarantee concurrency safety:

### 1. Redis Distributed Lock
Before executing any write operation for a user, the backend attempts to acquire an in-memory lock:
- **Key**: `lock:subscription:user:<userId>`
- **TTL**: 5 seconds (failsafe release)
- **Operation**: Atomic `SET NX PX` lock acquisition.
- If the lock is held (e.g., simultaneous request), the duplicate request is rejected immediately with `429 Too Many Requests`.
- The lock is atomically released via a Lua script matching the token after the Postgres transaction completes.

### 2. PostgreSQL Row-Level locking (`SELECT ... FOR UPDATE`)
To guarantee database integrity:
- Writes are performed inside a transaction (`BEGIN;` / `COMMIT;`).
- The user's database record is locked: `SELECT * FROM users WHERE id = $1 FOR UPDATE;`.
- This serializes all operations for the specific user across any concurrent backend processes.
- An overlap check is performed:
  ```sql
  SELECT * FROM subscriptions 
  WHERE user_id = $1 
    AND start_date <= $3 
    AND end_date >= $2;
  ```
- If an overlap exists, the transaction is aborted (`ROLLBACK;`) and a `409 Conflict` is returned.

### 3. Redis Active Caching
- Checking active subscriptions is cached in Redis under `cache:subscription:user:<userId>`.
- Cache is automatically invalidated (`DEL`) when a new subscription is successfully created.

---

## ⚙️ Project Structure
```text
├── backend/
│   ├── src/
│   │   ├── config/      # DB configurations (Postgres, Mongo, Redis)
│   │   ├── controllers/ # Subscription controller with transaction logic
│   │   ├── models/      # MongoDB Log Schema
│   │   ├── utils/       # Redis locking utilities
│   │   └── server.js    # Express entry point
│   ├── scripts/         # Programmatic concurrency tester
│   └── package.json
├── frontend/
│   ├── src/             # App.jsx React dashboard and App.css
│   ├── index.html
│   └── package.json
└── README.md
```

---

## 🛠️ How to Setup and Run

### Prerequisites
Ensure PostgreSQL, Redis, and MongoDB are installed and running locally.

### 1. Database Initialization (PostgreSQL)
Create a database named `subscription_db` and initialize the schema:
```sql
CREATE TABLE users (
    id SERIAL PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    email VARCHAR(255) UNIQUE NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE subscriptions (
    id SERIAL PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    start_date DATE NOT NULL,
    end_date DATE NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT check_dates CHECK (start_date <= end_date)
);

-- Seed users
INSERT INTO users (name, email) VALUES
('Alice Smith', 'alice@example.com'),
('Bob Jones', 'bob@example.com'),
('Charlie Brown', 'charlie@example.com');
```

### 2. Run Backend
1. Create a `backend/.env` file with your configuration:
   ```env
   PORT=5000
   PG_USER=postgres
   PG_PASSWORD=your_postgres_password
   PG_HOST=localhost
   PG_PORT=5432
   PG_DATABASE=subscription_db
   MONGO_URI=mongodb://localhost:27017/subscription_logs
   REDIS_URL=redis://localhost:6379
   ```
2. Install dependencies and start server:
   ```bash
   cd backend
   npm install
   npm start
   ```

### 3. Run Frontend
1. Install dependencies and start development server:
   ```bash
   cd frontend
   npm install
   npm run dev
   ```
2. Open [http://localhost:5173/](http://localhost:5173/) in your browser.

---

## 🧪 Testing Concurrency

### Programmatic Test
To simulate simultaneous API requests:
```bash
cd backend
node scripts/test-concurrency.js
```
The test fires two concurrent requests at the exact same millisecond. Output will demonstrate one request succeeding (`201`) and the other failing with the Redis lock (`429`), resulting in exactly one subscription in PostgreSQL.
