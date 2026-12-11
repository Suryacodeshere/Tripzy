import { dbService } from './dbService.js';
import { verifyToken } from './routes/auth.js';
import { withoutPin, sanitizeRide, idOf, isRidePassenger, isRideDriver } from './rideView.js';

let ioInstance = null;

// Track active socket connections: userId -> socketId
const activeConnections = new Map();

export function initSocket(io) {
  ioInstance = io;

  io.on('connection', (socket) => {
    // 1. Join user-specific room upon authentication.
    // The user id and role are taken from the JWT, not from the client payload.
    socket.on('auth:join', (data) => {
      const token = data && data.token;
      if (!token) {
        socket.emit('auth:error', { message: 'Socket authentication requires a token.' });
        return;
      }

      let decoded;
      try {
        decoded = verifyToken(token);
      } catch (err) {
        socket.emit('auth:error', { message: 'Invalid or expired token.' });
        return;
      }

      socket.userId = decoded.userId.toString();
      socket.role = decoded.role;
      activeConnections.set(socket.userId, socket.id);
      socket.join(`user_${socket.userId}`);

      console.log(`🔌 User connected: ${decoded.name} (${decoded.role}) - Socket: ${socket.id}`);

      // If driver, join the active drivers pool room
      if (decoded.role === 'driver') {
        socket.join('drivers_pool');
      }
    });

    // 2. Join a specific ride room to share tracking updates (participants only)
    socket.on('ride:join', async (data) => {
      if (!socket.userId || !data || !data.rideId) return;
      try {
        const ride = await dbService.getRideById(data.rideId);
        if (!ride) return;
        if (!isRidePassenger(ride, socket.userId) && !isRideDriver(ride, socket.userId)) return;
        socket.join(`ride_${data.rideId}`);
        console.log(`🚗 Socket ${socket.id} joined ride room: ride_${data.rideId}`);
      } catch (err) {
        console.error('Socket ride:join error:', err.message);
      }
    });

    // 3. Driver transmits GPS position updates (authenticated drivers only)
    socket.on('location:update', async (data) => {
      if (!socket.userId || socket.role !== 'driver' || !data) return;
      const { lat, lng, rideId } = data;
      const driverUserId = socket.userId;

      if (lat === undefined || lng === undefined) return;

      const coordinates = [lng, lat]; // GeoJSON format: [longitude, latitude]

      try {
        if (rideId) {
          // Only relay positions for a ride room this driver has joined
          if (!socket.rooms.has(`ride_${rideId}`)) return;

          // Driver is on active trip: relay location in real-time to passenger
          io.to(`ride_${rideId}`).emit('location:update', {
            lat,
            lng,
            timestamp: new Date()
          });

          // Log location to database for history trace
          await dbService.logLocation({
            rideId,
            driverId: driverUserId,
            loc: {
              type: 'Point',
              coordinates
            }
          });
        } else {
          // Driver is online but idle: update their live profile position
          const updatedProfile = await dbService.updateDriverProfile(driverUserId, {
            currentLoc: {
              type: 'Point',
              coordinates
            },
            isOnline: true
          });

          // Broadcast to all clients (passengers) that a driver location updated
          if (updatedProfile) {
            io.emit('driver:location_changed', {
              driverId: driverUserId,
              coordinates,
              vehicleType: updatedProfile.vehicleType,
              rating: updatedProfile.rating
            });
          }
        }
      } catch (error) {
        console.error('Socket location update error:', error.message);
      }
    });

    // 4. Handle disconnection
    socket.on('disconnect', () => {
      if (socket.userId) {
        activeConnections.delete(socket.userId);
        console.log(`🔌 User disconnected: ${socket.userId} - Socket: ${socket.id}`);
      }
    });
  });
}

// Utility functions to emit messages from HTTP controllers
export const socketEmitter = {
  // Notify specific driver of a new ride request (the start PIN is never sent to drivers)
  notifyDriverOfRideRequest(driverUserId, rideData) {
    if (ioInstance) {
      console.log(`📡 Sending ride request to driver user_${driverUserId}`);
      ioInstance.to(`user_${driverUserId}`).emit('ride:request', withoutPin(rideData));
    }
  },

  // Notify all online drivers in the drivers pool
  notifyAllDrivers(rideData) {
    if (ioInstance) {
      console.log('📡 Broadcasting ride request to drivers_pool room');
      ioInstance.to('drivers_pool').emit('ride:request', withoutPin(rideData));
    }
  },

  // Notify all participants in a ride room of a status change (accepted, arrived, started, completed).
  // Only the passenger's personal room receives the start PIN.
  emitRideStatusUpdate(rideId, status, rideData) {
    if (ioInstance) {
      console.log(`🚗 Broadcasting ride:${status} for ride_${rideId}`);
      const passengerId = rideData.passengerId ? idOf(rideData.passengerId) : null;
      const driverId = rideData.driverId ? idOf(rideData.driverId) : null;
      const publicRide = withoutPin(rideData);

      let rideRoom = ioInstance.to(`ride_${rideId}`);
      if (passengerId) rideRoom = rideRoom.except(`user_${passengerId}`);
      rideRoom.emit('ride:status_changed', { status, ride: publicRide });

      // Also send to the participants' personal rooms as a fallback
      if (passengerId) {
        ioInstance.to(`user_${passengerId}`).emit('ride:status_changed', { status, ride: sanitizeRide(rideData) });
      }
      if (driverId) {
        ioInstance.to(`user_${driverId}`).except(`ride_${rideId}`).emit('ride:status_changed', { status, ride: publicRide });
      }
    }
  }
};
