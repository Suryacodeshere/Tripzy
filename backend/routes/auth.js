import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { dbService } from '../dbService.js';

const router = express.Router();

// No hard-coded fallback secret: if JWT_SECRET is missing (local demo), use a random
// secret for this process only. Tokens then stop working after a restart.
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.JWT_SECRET) {
  console.warn('⚠️ JWT_SECRET is not set. Using a temporary random secret; sessions end when the server restarts.');
}

// Verify a token and return its payload (used by the Socket.IO handshake as well)
export function verifyToken(token) {
  return jwt.verify(token, JWT_SECRET);
}

// Simple in-memory limiter for failed logins (per IP + e-mail, per 15 minutes)
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;
const failedLogins = new Map();
function loginKey(req) {
  return `${req.ip}|${(req.body && req.body.email ? String(req.body.email) : '').toLowerCase()}`;
}
function isLoginBlocked(req) {
  const entry = failedLogins.get(loginKey(req));
  if (!entry) return false;
  if (Date.now() - entry.start > LOGIN_WINDOW_MS) {
    failedLogins.delete(loginKey(req));
    return false;
  }
  return entry.count >= LOGIN_MAX_FAILURES;
}
function recordLoginFailure(req) {
  const key = loginKey(req);
  const entry = failedLogins.get(key);
  if (!entry || Date.now() - entry.start > LOGIN_WINDOW_MS) {
    failedLogins.set(key, { start: Date.now(), count: 1 });
  } else {
    entry.count += 1;
  }
}

// Authentication Middleware
export function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token || token === 'null' || token === 'undefined') {
    return res.status(401).json({ message: 'Access denied. No token provided.' });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch (error) {
    res.status(403).json({ message: 'Invalid or expired token.' });
  }
}

// POST /api/auth/register
router.post('/register', async (req, res) => {
  const { name, email, phone, password, role, vehicleName, vehicleNumber, vehicleType, adminCode } = req.body;

  if (!name || !email || !phone || !password || !role) {
    return res.status(400).json({ message: 'Please provide all required fields.' });
  }

  if (!['passenger', 'driver', 'admin'].includes(role)) {
    return res.status(400).json({ message: 'Invalid role specified.' });
  }

  // Administrator accounts cannot be self-registered. They need the ADMIN_SIGNUP_CODE
  // configured on the server (no code configured means no public admin sign-up).
  if (role === 'admin') {
    const signupCode = process.env.ADMIN_SIGNUP_CODE;
    if (!signupCode || adminCode !== signupCode) {
      return res.status(403).json({ message: 'Administrator accounts cannot be created through public registration.' });
    }
  }

  if (role === 'driver' && (!vehicleName || !vehicleNumber)) {
    return res.status(400).json({ message: 'Vehicle name and number are required for drivers.' });
  }

  try {
    // Check if user already exists
    const existingUser = await dbService.findUserByEmail(email);
    if (existingUser) {
      return res.status(400).json({ message: 'User with this email already exists.' });
    }

    // Hash password
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);

    // Create user
    const newUser = await dbService.createUser({
      name,
      email,
      phone,
      passwordHash,
      role
    });

    let driverProfile = null;
    if (role === 'driver') {
      driverProfile = await dbService.createDriverProfile({
        userId: newUser._id,
        vehicleName,
        vehicleNumber,
        vehicleType: vehicleType || 'sedan'
      });
    }

    // Sign JWT
    const token = jwt.sign(
      { userId: newUser._id, role: newUser.role, name: newUser.name },
      JWT_SECRET,
      { expiresIn: '7d' }
    );

    res.status(201).json({
      message: 'Registration successful',
      token,
      user: {
        id: newUser._id,
        name: newUser.name,
        email: newUser.email,
        phone: newUser.phone,
        role: newUser.role
      },
      driverProfile: driverProfile ? {
        vehicleName: driverProfile.vehicleName,
        vehicleNumber: driverProfile.vehicleNumber,
        vehicleType: driverProfile.vehicleType,
        rating: driverProfile.rating
      } : null
    });
  } catch (error) {
    console.error('Registration error:', error);
    res.status(500).json({ message: 'Server error during registration.', error: error.message });
  }
});

// POST /api/auth/login
router.post('/login', async (req, res) => {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({ message: 'Please provide email and password.' });
  }

  if (isLoginBlocked(req)) {
    return res.status(429).json({ message: 'Too many failed login attempts. Please try again in 15 minutes.' });
  }

  try {
    const user = await dbService.findUserByEmail(email);
    if (!user) {
      recordLoginFailure(req);
      return res.status(401).json({ message: 'Invalid email or password.' });
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      recordLoginFailure(req);
      return res.status(401).json({ message: 'Invalid email or password.' });
    }

    let driverProfile = null;
    if (user.role === 'driver') {
      driverProfile = await dbService.getDriverProfileByUserId(user._id);
    }

    // Sign JWT
    const token = jwt.sign(
      { userId: user._id, role: user.role, name: user.name },
      JWT_SECRET,
      { expiresIn: '7d' }
    );

    res.json({
      message: 'Login successful',
      token,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        role: user.role
      },
      driverProfile: driverProfile ? {
        vehicleName: driverProfile.vehicleName,
        vehicleNumber: driverProfile.vehicleNumber,
        vehicleType: driverProfile.vehicleType,
        rating: driverProfile.rating,
        isOnline: driverProfile.isOnline,
        currentLoc: driverProfile.currentLoc
      } : null
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ message: 'Server error during login.', error: error.message });
  }
});

// GET /api/auth/me
router.get('/me', authenticateToken, async (req, res) => {
  try {
    const user = await dbService.findUserById(req.user.userId);
    if (!user) {
      return res.status(404).json({ message: 'User not found.' });
    }

    let driverProfile = null;
    if (user.role === 'driver') {
      driverProfile = await dbService.getDriverProfileByUserId(user._id);
    }

    res.json({
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        role: user.role
      },
      driverProfile: driverProfile ? {
        vehicleName: driverProfile.vehicleName,
        vehicleNumber: driverProfile.vehicleNumber,
        vehicleType: driverProfile.vehicleType,
        rating: driverProfile.rating,
        isOnline: driverProfile.isOnline,
        currentLoc: driverProfile.currentLoc
      } : null
    });
  } catch (error) {
    console.error('Fetch user details error:', error);
    res.status(500).json({ message: 'Server error fetching user details.' });
  }
});

// GET /api/auth/users (Fetch All Users - Admin only)
router.get('/users', authenticateToken, async (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ message: 'Access denied. Admin only.' });
  }
  try {
    const users = await dbService.getAllUsers();
    res.json(users);
  } catch (error) {
    console.error('Fetch all users error:', error);
    res.status(500).json({ message: 'Server error fetching users.' });
  }
});

// PATCH /api/auth/driver-status (Driver online/offline and position sync)
router.patch('/driver-status', authenticateToken, async (req, res) => {
  if (req.user.role !== 'driver') {
    return res.status(403).json({ message: 'Only drivers can update driver status.' });
  }

  const { isOnline, coordinates } = req.body;
  const updateData = {};
  if (typeof isOnline === 'boolean') {
    updateData.isOnline = isOnline;
  }
  if (coordinates && Array.isArray(coordinates) && coordinates.length === 2) {
    updateData.currentLoc = {
      type: 'Point',
      coordinates
    };
  }

  try {
    const updatedProfile = await dbService.updateDriverProfile(req.user.userId, updateData);
    res.json({
      message: 'Driver status updated successfully',
      driverProfile: updatedProfile
    });
  } catch (error) {
    console.error('Update driver status error:', error);
    res.status(500).json({ message: 'Server error updating driver status.' });
  }
});

export default router;
