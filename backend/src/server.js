const express = require('express');
const cors = require('cors');
require('dotenv').config();

const connectMongo = require('./config/mongo');
const redisClient = require('./config/redis');
const subscriptionController = require('./controllers/subscriptionController');
const authController = require('./controllers/authController');
const jwtAuth = require('./middleware/auth');
const subscriptionRateLimiter = require('./middleware/rateLimiter');

const app = express();
const PORT = process.env.PORT || 5000;

// Security and parser middleware
app.use(cors());
app.use(express.json({ limit: '10kb' })); // Restrict payload size to prevent DOS attacks

// Public Authentication Routes
app.post('/api/auth/register', authController.register);
app.post('/api/auth/login', authController.login);

// Public Selection & Analytics Routes (used by the dashboard demo)
app.get('/api/users', subscriptionController.getUsers);
app.get('/api/logs', subscriptionController.getLogs);

// Secure Subscription Routes (requires JWT)
app.get('/api/subscriptions/active', jwtAuth, subscriptionController.getActiveSubscription);
app.get('/api/subscriptions', jwtAuth, subscriptionController.getUserSubscriptions);

// Secure & Rate-Limited Subscription Creation
app.post('/api/subscriptions', jwtAuth, subscriptionRateLimiter, subscriptionController.createSubscription);

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    time: new Date(),
    databases: {
      redis: redisClient.isOpen ? 'connected' : 'disconnected',
    },
  });
});

// Centralized Error Handling Middleware (No raw stack traces in responses)
app.use((err, req, res, next) => {
  console.error('Unhandled Server Error:', err);
  res.status(500).json({
    error: 'An unexpected error occurred on the server.',
    message: process.env.NODE_ENV === 'development' ? err.message : undefined,
  });
});

// Server Initialization
async function startServer() {
  try {
    // 1. Connect to MongoDB
    await connectMongo();

    // 2. Connect to Redis Client
    await redisClient.connect();
    console.log('Successfully connected to Redis');

    // 3. Start Listening
    app.listen(PORT, () => {
      console.log(`Backend server is running on http://localhost:${PORT}`);
    });
  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
}

startServer();
