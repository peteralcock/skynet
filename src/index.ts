import express from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import config, { validateConfig } from './config/session.config';
import sessionRoutes from './routes/session.routes';
import { getFirebaseSessionService } from './services/firebase-session.service';
import { getSessionStore } from './services/session-store.service';

/**
 * Firebase Auth Sessions Server
 *
 * HIPAA-compliant session management for Firebase Authentication.
 *
 * Features:
 * - Secure Firebase session cookies (not custom JWT)
 * - Activity tracking for automatic logoff
 * - Video session support with extended timeout
 * - Redis-based session state storage
 * - Proper middleware verification on every request
 */

const app = express();
const PORT = process.env.PORT || 3000;

// Validate configuration on startup
try {
  validateConfig();
} catch (error) {
  console.error('Configuration validation failed:', error);
  process.exit(1);
}

// Security middleware
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'https:'],
    },
  },
}));

// Rate limiting for auth endpoints
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // 100 requests per window
  message: {
    error: 'RATE_LIMITED',
    message: 'Too many requests, please try again later',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Stricter rate limiting for login
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // 10 login attempts per window
  message: {
    error: 'RATE_LIMITED',
    message: 'Too many login attempts, please try again later',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Parse JSON and cookies
app.use(express.json({ limit: '10kb' }));
app.use(cookieParser());

// Trust proxy for correct IP detection behind load balancer
app.set('trust proxy', 1);

// Apply rate limiting
app.use('/api/session', authLimiter);
app.use('/api/session/login', loginLimiter);

// Session routes
app.use('/api/session', sessionRoutes);

// Health check endpoint
app.get('/health', (_req, res) => {
  res.json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    config: {
      inactivityTimeout: config.hipaa.standardTimeout,
      videoTimeout: config.hipaa.videoSessionTimeout,
      warningPeriod: config.hipaa.warningPeriod,
    },
  });
});

// Error handling middleware
app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('Unhandled error:', err);
  res.status(500).json({
    error: 'INTERNAL_ERROR',
    message: 'An unexpected error occurred',
  });
});

// Initialize services and start server
async function startServer(): Promise<void> {
  try {
    // Initialize Firebase
    const firebaseService = getFirebaseSessionService();
    if (!firebaseService.isInitialized()) {
      throw new Error('Firebase failed to initialize');
    }

    // Initialize Redis session store
    getSessionStore();

    // Start server
    app.listen(PORT, () => {
      console.log(`Server running on port ${PORT}`);
      console.log('HIPAA Session Configuration:');
      console.log(`  - Standard timeout: ${config.hipaa.standardTimeout / 60000} minutes`);
      console.log(`  - Video timeout: ${config.hipaa.videoSessionTimeout / 60000} minutes`);
      console.log(`  - Warning period: ${config.hipaa.warningPeriod / 60000} minutes`);
      console.log(`  - Audit logging: ${config.hipaa.enableAuditLogging ? 'enabled' : 'disabled'}`);
    });
  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
}

// Graceful shutdown
process.on('SIGTERM', async () => {
  console.log('SIGTERM received, shutting down gracefully...');
  const store = getSessionStore();
  await store.close();
  process.exit(0);
});

process.on('SIGINT', async () => {
  console.log('SIGINT received, shutting down gracefully...');
  const store = getSessionStore();
  await store.close();
  process.exit(0);
});

// Start the server
startServer();

export default app;
