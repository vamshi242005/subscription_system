const db = require('../config/db');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const Log = require('../models/Log');

const jwtSecret = process.env.JWT_SECRET || 'super_secret_subscription_key_12345';

// Helper to log auth actions in MongoDB
const writeAuthAudit = async (userId, action, email, status, reason, details) => {
  try {
    await Log.create({
      userId: userId || 0,
      action,
      status,
      reason,
      details: {
        email,
        ...details,
      },
    });
  } catch (err) {
    console.error('Failed to log auth audit to MongoDB:', err);
  }
};

/**
 * Register a new user
 */
const register = async (req, res) => {
  const { name, email, password } = req.body;

  // Validation
  if (!name || !email || !password) {
    return res.status(400).json({ error: 'All fields (name, email, password) are required.' });
  }

  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(email)) {
    return res.status(400).json({ error: 'Invalid email address format.' });
  }

  if (password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters long.' });
  }

  try {
    // Hash password
    const hashedPassword = bcrypt.hashSync(password, 10);

    // Insert user to PostgreSQL
    const queryText = `
      INSERT INTO users (name, email, password_hash) 
      VALUES ($1, $2, $3) 
      RETURNING id, name, email, created_at
    `;
    const { rows } = await db.query(queryText, [name, email.toLowerCase().trim(), hashedPassword]);
    const newUser = rows[0];

    // Generate JWT token
    const token = jwt.sign(
      { id: newUser.id, email: newUser.email },
      jwtSecret,
      { expiresIn: '2h' }
    );

    // Audit log
    await writeAuthAudit(newUser.id, 'USER_REGISTER', newUser.email, 'SUCCESS', 'NONE');

    res.status(201).json({
      message: 'User registered successfully!',
      token,
      user: {
        id: newUser.id,
        name: newUser.name,
        email: newUser.email,
      },
    });

  } catch (error) {
    console.error('Registration error:', error);

    // Check unique constraint violation
    if (error.code === '23505') {
      await writeAuthAudit(0, 'USER_REGISTER_FAIL', email, 'FAILED', 'CONFLICT', { message: 'Email already exists' });
      return res.status(409).json({ error: 'Email is already registered. Please login instead.' });
    }

    await writeAuthAudit(0, 'USER_REGISTER_FAIL', email, 'FAILED', 'SYSTEM_ERROR', { error: error.message });
    res.status(500).json({ error: 'Internal server error during user registration.' });
  }
};

/**
 * Login user
 */
const login = async (req, res) => {
  const { email, password } = req.body;

  // Validation
  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password are required.' });
  }

  try {
    // Find user in PostgreSQL
    const { rows } = await db.query('SELECT * FROM users WHERE email = $1', [email.toLowerCase().trim()]);
    if (rows.length === 0) {
      await writeAuthAudit(0, 'USER_LOGIN_FAIL', email, 'FAILED', 'INVALID_CREDENTIALS', { message: 'User not found' });
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const user = rows[0];

    // Compare passwords
    const isMatch = bcrypt.compareSync(password, user.password_hash);
    if (!isMatch) {
      await writeAuthAudit(user.id, 'USER_LOGIN_FAIL', email, 'FAILED', 'INVALID_CREDENTIALS', { message: 'Password mismatch' });
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    // Generate JWT token
    const token = jwt.sign(
      { id: user.id, email: user.email },
      jwtSecret,
      { expiresIn: '2h' }
    );

    // Audit log
    await writeAuthAudit(user.id, 'USER_LOGIN', user.email, 'SUCCESS', 'NONE');

    res.json({
      message: 'Logged in successfully!',
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
      },
    });

  } catch (error) {
    console.error('Login error:', error);
    await writeAuthAudit(0, 'USER_LOGIN_FAIL', email, 'FAILED', 'SYSTEM_ERROR', { error: error.message });
    res.status(500).json({ error: 'Internal server error during login.' });
  }
};

module.exports = {
  register,
  login,
};
