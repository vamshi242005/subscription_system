# System Design Document: Concurrency-Safe Subscription System

## 1. Executive Summary & Architecture Overview

This system provides a robust solution for user subscription management. The primary focus of the implementation is concurrency safety—preventing overlapping subscriptions for a single user even when concurrent, near-simultaneous write requests are fired (e.g. through quick button double-clicks or multiple open browser tabs).

### High-Level Architecture Diagram
The system is built on a multi-tier stack, routing requests through security and validation middlewares before interacting with the primary database, cache, and audit store:

```mermaid
graph TD
    Client[React Client] -->|HTTPS Requests| LB[Load Balancer / Nginx]
    LB -->|Express.js| AppServer[App Server Node.js]
    
    subgraph Middlewares
        AppServer --> JWT[JWT Auth Middleware]
        JWT --> RateLimit[Redis Rate Limiter]
        RateLimit --> Lock[Redis Distributed Lock]
    end
    
    subgraph Data Tier
        Lock --> PG[(PostgreSQL Pool)]
        Lock --> Redis[(Redis Cache/Locks)]
        Lock --> Mongo[(MongoDB Audit Logs)]
    end
    
    PG -->|Primary Write/Read| SubTable[(Subscriptions Table)]
    Redis -->|Read-through Cache| ActiveSubCache[(Active Sub Cache)]
    Mongo -->|Write-heavy Audit Trails| LogsColl[(Activity Logs Collection)]
```

---

## 2. Database Selection & Schema Design

Using the right database for the right type of data is critical for scaling a high-throughput transaction system:

### 2.1 Primary Database: PostgreSQL (Core Transactional Data)
* **Rationale**: Subscriptions represent a financial/operational agreement that requires strict ACID compliance. PostgreSQL provides robust transactional safety (`BEGIN`/`COMMIT`), relational mapping (`FOREIGN KEY` constraints), check constraints, and powerful row-level locking capabilities (`FOR UPDATE`) to handle concurrent operations safely.
* **Schema Design**:
  ```sql
  -- Core Users Table
  CREATE TABLE users (
      id SERIAL PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      email VARCHAR(255) UNIQUE NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  );

  -- Transactional Subscriptions Table
  CREATE TABLE subscriptions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      start_date DATE NOT NULL,
      end_date DATE NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT check_dates CHECK (start_date <= end_date)
  );

  -- Indexes for Performance & Query Optimization
  CREATE INDEX idx_subscriptions_user_id ON subscriptions(user_id);
  CREATE INDEX idx_subscriptions_dates ON subscriptions(start_date, end_date);
  ```
  * **Indexes**: 
    - `idx_subscriptions_user_id` optimizes historical queries and user-specific lookups.
    - `idx_subscriptions_dates` speeds up overlap validations (preventing full-table scans during writes).

### 2.2 Cache Layer: Redis (In-Memory Locks & Caching)
* **Rationale**: Caching hot reads (e.g. active subscription status) reduces PostgreSQL load from \(O(N)\) database scans to \(O(1)\) in-memory checks. Additionally, Redis supports atomic operations (`SET NX PX`) ideal for lightweight, high-performance distributed locking and rate limiting.
* **Key Schemas**:
  - `lock:subscription:user:<userId>`: Lock key with a 5s TTL to serialize user actions at the API layer.
  - `cache:subscription:user:<userId>`: Caches active subscription details. Invalidated on write.
  - `rate_limit:subscriptions:<userId/IP>`: Increment counter for write rate-limiting.

### 2.3 Secondary Database: MongoDB (Activity & Audit Logs)
* **Rationale**: Audit logging and activity streams are write-heavy, unstructured, append-only data. Writing logs to a relational database puts unnecessary lock contention on tables. MongoDB's document store handles high write throughput efficiently and allows flexible schemas to store arbitrary request details.
* **Document Schema**:
  ```typescript
  {
    userId: Number,
    action: String,       // 'CREATE_ATTEMPT' | 'CREATE_SUCCESS' | 'CREATE_FAILURE_LOCK' | 'RATE_LIMIT_VIOLATION'
    startDate: Date,      // Optional
    endDate: Date,        // Optional
    status: String,       // 'SUCCESS' | 'FAILED' | 'PENDING'
    reason: String,       // 'OVERLAP' | 'CONCURRENCY_LOCK' | 'SYSTEM_ERROR'
    timestamp: Date,
    details: Object       // Arbitrary JSON (IP address, client metadata, overlap ranges)
  }
  ```

---

## 3. Concurrency-Safety Architecture

To guarantee that a user cannot create overlapping subscriptions, the system implements a dual-locking mechanism:

### 3.1 Redis Distributed Locking (API Level Protection)
Before entering the database layer, the Node.js application attempts to acquire an in-memory lock on the user ID:
1. **Acquisition**: `SET lock:subscription:user:<userId> <token> NX PX 5000`
   - `NX`: Set key only if it does not already exist.
   - `PX 5000`: Expire in 5 seconds (failsafe to prevent deadlocks in case of app crash).
2. **Rejection**: If the lock is held, the request is aborted immediately with `429 Too Many Requests`.
3. **Atomic Release**: A Lua script ensures the lock is only deleted if the token matches, preventing a slow request from releasing a lock acquired by a newer request:
   ```lua
   if redis.call("get", KEYS[1]) == ARGV[1] then
     return redis.call("del", KEYS[1])
   else
     return 0
   end
   ```

### 3.2 PostgreSQL Row-Level Locking (Database Level Protection)
If the Redis lock is bypassed or is unavailable (due to Redis failure), the database transaction enforces strict serialization:
1. **Begin Transaction**: `BEGIN;`
2. **Acquire User Row Lock**: `SELECT id FROM users WHERE id = $1 FOR UPDATE;`
   - *Why this row?* Locking the user row serializes all operations for that specific user. Locking `subscriptions` does not work because if the user has no subscriptions, no rows exist to lock!
3. **Verify Overlaps**: 
   - A SQL query checks for overlapping intervals: `start_date <= requested_end_date` AND `end_date >= requested_start_date`.
4. **Write and Commit**:
   - If an overlap exists: `ROLLBACK;` and return `409 Conflict`.
   - If clear: `INSERT ...;` and `COMMIT;`.

```
Concurrent Requests Thread Trace:

Request A (Thread 1)             Request B (Thread 2)
  │                                │
  ├── Acquire Redis Lock ──────────┼── Attempt Redis Lock
  │   (Success: returns token)     │   (Fails: Returns null)
  │                                │
  ├── Begin SQL Transaction        ├── Rejects Request (429)
  │                                └── (Bypassed: block at DB)
  ├── Acquire User Row Lock        │
  │   (SELECT ... FOR UPDATE)      │
  │                                ├── Attempts User Row Lock
  ├── Check Overlaps (0 found)     │   (Blocks; waits for Lock A)
  │                                │
  ├── Insert Subscription          │
  │                                │
  ├── Commit Transaction           │
  │   (Releases Row Lock) ─────────┼── (Acquires Row Lock)
  │                                │
  └── Invalidate Cache & Lock      ├── Check Overlaps (Finds Sub A)
                                   │
                                   ├── Rollback Transaction (409)
                                   └── Release Lock
```

---

## 4. Security & Non-Functional Requirements

### 4.1 Security & Authentication
- **User Authentication**: Secured with JSON Web Tokens (JWT). Upon successful login `/api/auth/login`, a token signed with `JWT_SECRET` is generated. All subscription write/read endpoints require this token in the `Authorization: Bearer <token>` header.
- **Credential Hashing**: User passwords are encrypted using `bcryptjs` (blowfish cipher with 10 salt rounds) before database storage.
- **Input Sanitization**: Email inputs are validated against standard RFC regex. Date inputs are checked to ensure they are valid dates (e.g. rejecting 2026-02-30) and that `start_date <= end_date`.

### 4.2 Rate Limiting
To prevent API denial-of-service and abuse, the write endpoint (`POST /api/subscriptions`) is rate-limited using Redis:
- A user is allowed a maximum of **5 subscription creation attempts per minute**.
- The middleware checks `rate_limit:subscriptions:<userId>`, incrementing the count and establishing a 60-second sliding expiration.
- If the threshold is exceeded, a `429 Too Many Requests` is returned without executing database calls.
- **Fail-Open Design**: If the Redis server crashes, the rate-limiter intercepts the failure and allows requests to pass through to the database, ensuring high availability.

### 4.3 Error Handling
- **Centralized Middleware**: Express catches all unhandled exceptions, logs them internally, and returns uniform JSON responses (e.g. `500 Internal Server Error`) instead of raw stack traces.
- **DB/Redis Downtime**: Database connection failures and Redis connection dropouts are caught gracefully. Caching and rate-limiting fail-open to PostgreSQL transactional safety.

---

## 5. Horizontal Scaling Strategy (100x Traffic)

To scale this system to handle 100x the current traffic (e.g., millions of requests), the following infrastructure upgrades are proposed:

### 5.1 Load Balancer & Application Tier
* **Horizontal Auto-scaling**: Deploy Node.js containers in a stateless configuration behind a load balancer (such as Nginx, AWS ALB, or Cloudflare). Scale containers horizontally (using Kubernetes or AWS ECS) based on CPU/Memory usage.
* **Stateless Design**: Because all session states are stored in JWTs and all locks/caches reside in Redis, any application server can handle any incoming request.

### 5.2 Cache Tier (Redis Scaling)
* **Redis Cluster**: Scale Redis using Redis Cluster (sharding). Keys like `cache:subscription:user:<userId>` contain the hash tag `{user:<userId>}` to ensure that locks, caches, and rate-limits for a specific user map to the same Redis node, enabling multi-node Redis operations safely.
* **Replication**: Configure master-replica pairs for Redis nodes to ensure high availability and prevent cache loss during failovers.

### 5.3 Database Tier (PostgreSQL Scaling)
PostgreSQL handles the transactional core and is the primary bottleneck under 100x write load:
* **Connection Pooling**: Node app servers open many concurrent database connections, which can exhaust PostgreSQL resources. We deploy **PgBouncer** in front of PostgreSQL to reuse connections, restricting database-side connections to a optimal pool size (e.g. 100 connections).
* **Read-Write Splitting**: Set up PostgreSQL **Read Replicas** with streaming replication. 
  - Write queries (`INSERT`, `UPDATE`, transactions) are routed to the Primary node.
  - Read queries (such as fetching subscription history or user profiles) are routed to Read Replicas, offloading 80% of database operations from the Primary node.
* **Sharding / Partitioning**:
  - **Table Partitioning**: Partition the `subscriptions` table by date range (e.g. monthly partitions). This keeps indexes small and speeds up scans.
  - **Horizontal Sharding**: For extreme scale, partition data by `user_id` range across multiple PostgreSQL database nodes (using tools like Citus Data).

### 5.4 Logging Tier (MongoDB Scaling)
* **Write Buffering**: To prevent MongoDB from bottlenecking during high write volume, route audit logs through a Message Queue (such as RabbitMQ or Apache Kafka). The backend server writes log events to the queue, and background workers process the queue asynchronously to persist logs in MongoDB, protecting the core application flow from write-latency.
