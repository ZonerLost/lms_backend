const jwt = require('jsonwebtoken');
const User = require('../models/User');

/**
 * Authenticate socket connection using JWT token
 * @param {Object} socket - Socket.io socket object
 * @param {Function} next - Next middleware function
 */
const authenticateSocket = async (socket, next) => {
  try {
    // Get token from handshake auth or query
    const token = socket.handshake.auth?.token || socket.handshake.query?.token;

    if (!token) {
      return next(new Error('Authentication error: No token provided'));
    }

    // Verify token
    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    // Get user from database
    const user = await User.findById(decoded.id).select('-password');

    if (!user) {
      return next(new Error('Authentication error: User not found'));
    }

    if (!user.isActive) {
      return next(new Error('Authentication error: User account is deactivated'));
    }

    // Verify role (superadmin, admin, instructor, and learner can connect)
    if (!['superadmin', 'admin', 'instructor', 'learner'].includes(user.role)) {
      return next(new Error('Authentication error: Unauthorized role'));
    }

    // Attach user to socket
    socket.user = user;
    socket.userId = user._id.toString();
    socket.userRole = user.role;

    next();
  } catch (error) {
    console.error('Socket authentication error:', error);
    next(new Error('Authentication error: Invalid token'));
  }
};

module.exports = authenticateSocket;

