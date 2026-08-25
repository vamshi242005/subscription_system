const express = require('express');
const cors = require('cors');
require('dotenv').config();

const connectMongo = require('./config/mongo');
const redisClient = require('./config/redis');
const subscriptionController = require('./controllers/subscriptionController');

const app = express();
const PORT = process.env.PORT || 5000;

// Middleware
app.use(cors());
app.use(express.json());

// Routes
app.get('/api/users', subscriptionController.getUsers);
app.get('/api/logs', subscriptionController.getLogs);
app.get('/api/users/:userId/subscriptions', subscriptionController.getUserSubscriptions);
app.get('/api/users/:userId/active', subscriptionController.getActiveSubscription);
app.post('/api/subscriptions', subscriptionController.createSubscription);

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({ status: 'ok', time: new Date() });
});

// Initialization function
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
