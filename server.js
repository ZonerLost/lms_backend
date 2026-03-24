const express = require('express');
const dotenv = require('dotenv');
const cors = require('cors');
const http = require('http');
const { Server } = require('socket.io');
const connectDB = require('./config/database');
const errorHandler = require('./middleware/errorHandler');
const authenticateSocket = require('./socket/socketAuth');
const { handleConnection } = require('./socket/socketHandlers');

// Load env vars
dotenv.config();

// Connect to database
connectDB();

// Initialize express app
const app = express();

// Create HTTP server
const server = http.createServer(app);

// Initialize Socket.IO
const io = new Server(server, {
  cors: {
    origin: process.env.FRONTEND_URL || 'http://localhost:5173',
    methods: ['GET', 'POST'],
    credentials: true,
  },
});

// Export io instance for use in routes
const { setIO } = require('./socket/socketInstance');
setIO(io);

// Socket.IO authentication middleware
io.use(authenticateSocket);

// Socket.IO connection handler
io.on('connection', (socket) => {
  handleConnection(io, socket);
});

// Middleware
app.use(cors({
  origin: process.env.FRONTEND_URL || 'http://localhost:5173',
  credentials: true,
}));

// Stripe webhook needs raw body - must be before express.json()
app.use('/api/stripe-webhook', require('./routes/stripeWebhook'));

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Routes
app.use('/api/auth', require('./routes/auth'));
app.use('/api/upload', require('./routes/upload'));
app.use('/api/courses', require('./routes/courses'));
app.use('/api/assignments', require('./routes/assignments'));
app.use('/api/quizzes', require('./routes/quizzes'));
app.use('/api/submissions', require('./routes/submissions'));
app.use('/api/course-submissions', require('./routes/courseSubmissions'));
app.use('/api/groups', require('./routes/groups'));
app.use('/api/events', require('./routes/events'));
app.use('/api/pharmacies', require('./routes/pharmacies'));
app.use('/api/videos', require('./routes/videos'));
app.use('/api/documents', require('./routes/documents'));
app.use('/api/pharmacy-videos', require('./routes/pharmacyVideos'));
app.use('/api/pharmacy-documents', require('./routes/pharmacyDocuments'));
app.use('/api/pharmacy-quizzes', require('./routes/pharmacyQuizzes'));
app.use('/api/pharmacy-assignments', require('./routes/pharmacyAssignments'));
app.use('/api/pharmacy-text-lessons', require('./routes/pharmacyTextLessons'));
app.use('/api/content-structure', require('./routes/contentStructure'));
app.use('/api/modules', require('./routes/modules'));
app.use('/api/announcements', require('./routes/announcements'));
app.use('/api/payments', require('./routes/payments'));
app.use('/api/course-payments', require('./routes/coursePayments'));
app.use('/api/plans', require('./routes/plans'));
app.use('/api/pharmacy-subscriptions', require('./routes/pharmacySubscriptions'));
app.use('/api/reviews', require('./routes/reviews'));
app.use('/api/questions', require('./routes/questions'));
app.use('/api/chats', require('./routes/chats'));
app.use('/api/conferences', require('./routes/conferences'));
app.use('/api/completions', require('./routes/completions'));
app.use('/api/learner-notifications', require('./routes/learnerNotifications'));
app.use('/api/message-notifications', require('./routes/messageNotifications'));
app.use('/api/notifications', require('./routes/assignmentNotifications'));
app.use('/api/super-admin-notifications', require('./routes/superAdminNotifications'));
app.use('/api/admin-notifications', require('./routes/adminNotifications'));
app.use('/api/import-course-notifications', require('./routes/importCourseNotifications'));
app.use('/api/super-admin-courses', require('./routes/superAdminCourses'));
app.use('/api/super-admin-quizzes', require('./routes/superAdminQuizzes'));
app.use('/api/super-admin-assignments', require('./routes/superAdminAssignments'));
app.use('/api/adminstatistics', require('./routes/adminstatistics'));
app.use('/api/admin', require('./routes/admin.routes'));
app.use('/api/superadminstatistics', require('./routes/superadminstatistics'));
app.use('/api/instructorstatistics', require('./routes/instructorstatistics'));
app.use('/api/financial-alerts', require('./routes/financialAlerts'));
app.use('/api/super-admin-impersonation', require('./routes/superAdminImpersonation'));
app.use('/api/settings', require('./routes/certificateTemplate'));
app.use('/api/certificates', require('./routes/certificates'));
app.use('/api/learner-report', require('./routes/learnerReport'));

// Health check route
app.get('/api/health', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'Server is running',
    timestamp: new Date().toISOString(),
  });
});

// Error handler middleware (must be last)
app.use(errorHandler);

// 404 handler
app.use('*', (req, res) => {
  res.status(404).json({
    success: false,
    message: 'Route not found',
  });
});

// Start cron jobs
const { subscriptionExpiryCheck } = require('./jobs/subscriptionExpiryCheck');
subscriptionExpiryCheck.start();
console.log('Subscription expiry check cron job started');

const { notificationScheduler } = require('./jobs/notificationScheduler');
notificationScheduler.start();
console.log('Notification scheduler cron job started');

const { paymentReminderScheduler } = require('./jobs/paymentReminderScheduler');
paymentReminderScheduler.start();
console.log('Payment reminder scheduler cron job started');

const { eventNotificationScheduler } = require('./jobs/eventNotificationScheduler');
eventNotificationScheduler.start();
console.log('Event notification scheduler cron job started');

const PORT = process.env.PORT || 5000;

server.listen(PORT, () => {
  console.log(`Server running in ${process.env.NODE_ENV || 'development'} mode on port ${PORT}`);
  console.log(`Socket.IO server initialized`);
});

// Handle unhandled promise rejections
process.on('unhandledRejection', (err, promise) => {
  console.log(`Error: ${err.message}`);
  // Close server & exit process
  server.close(() => process.exit(1));
});

