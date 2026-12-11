import 'dotenv/config';
import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import { connectDb } from './dbService.js';
import { initSocket } from './socket.js';
import authRoutes from './routes/auth.js';
import rideRoutes from './routes/rides.js';
import paymentRoutes from './routes/payments.js';

const app = express();
const server = http.createServer(app);

// Configure Socket.io with CORS
// Allowed origins: comma-separated list in CORS_ORIGIN (e.g. the Vercel URL).
// When it is not set (local development), all origins are allowed as before.
const allowedOrigins = (process.env.CORS_ORIGIN || '')
  .split(',')
  .map(o => o.trim())
  .filter(Boolean);
const corsOrigin = allowedOrigins.length > 0 ? allowedOrigins : '*';

const io = new Server(server, {
  cors: {
    origin: corsOrigin,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
    credentials: true
  }
});

// Save socket server instance to Express context so routes can access it if needed
app.set('io', io);

// Middlewares
app.use(cors({ origin: corsOrigin }));
// Keep the raw request body so the Razorpay webhook can verify its signature
app.use(express.json({
  verify: (req, res, buf) => {
    req.rawBody = buf;
  }
}));
// Never send password hashes in any JSON response
app.set('json replacer', (key, value) => (key === 'passwordHash' ? undefined : value));

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/rides', rideRoutes);
app.use('/api/payments', paymentRoutes);

// Health Check / Welcome Endpoint
app.get('/', (req, res) => {
  res.json({
    message: 'Welcome to the Tripzy Ride-Sharing API',
    status: 'online',
    time: new Date()
  });
});

// Global Error Handler
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({ message: 'Internal server error occurred.', error: err.message });
});

// Initialize real-time WebSocket socket manager
initSocket(io);

// Start server
const PORT = process.env.PORT || 5000;
server.listen(PORT, async () => {
  console.log(`🚀 Tripzy Backend server running on port ${PORT}`);
  // Connect to Database
  await connectDb();
});
