import { SessionConfig, HIPAALogoffConfig } from '../types/session.types';

/**
 * Session configuration for HIPAA-compliant Firebase authentication
 *
 * HIPAA § 164.312(a)(2)(iii) requires automatic logoff after inactivity.
 * This configuration implements:
 * - Secure session cookies with Firebase verification
 * - Activity-based session extension
 * - Automatic logoff with warning period
 * - Special handling for video sessions
 */

// Time constants (in milliseconds)
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Default session configuration
 */
export const defaultSessionConfig: SessionConfig = {
  cookieName: process.env.SESSION_COOKIE_NAME || '__session',
  // Firebase allows max 14 days, we use 7 days by default
  maxSessionDuration: parseInt(process.env.MAX_SESSION_DURATION || String(7 * DAY), 10),
  // HIPAA recommends 5-15 minutes, we default to 15 minutes
  inactivityTimeout: parseInt(process.env.INACTIVITY_TIMEOUT || String(15 * MINUTE), 10),
  // 2 minute warning before logoff
  warningGracePeriod: parseInt(process.env.WARNING_GRACE_PERIOD || String(2 * MINUTE), 10),
  secureCookie: process.env.NODE_ENV === 'production',
  cookieDomain: process.env.COOKIE_DOMAIN,
  cookiePath: '/',
  sameSite: process.env.NODE_ENV === 'production' ? 'strict' : 'lax',
};

/**
 * HIPAA automatic logoff configuration
 */
export const hipaaLogoffConfig: HIPAALogoffConfig = {
  // 15 minutes for standard sessions
  standardTimeout: parseInt(process.env.HIPAA_STANDARD_TIMEOUT || String(15 * MINUTE), 10),
  // 30 minutes for video sessions (users may not interact but are still present)
  videoSessionTimeout: parseInt(process.env.HIPAA_VIDEO_TIMEOUT || String(30 * MINUTE), 10),
  // 2 minute warning before logoff
  warningPeriod: parseInt(process.env.HIPAA_WARNING_PERIOD || String(2 * MINUTE), 10),
  // Video sessions must send heartbeat at least every 60 seconds
  videoHeartbeatInterval: parseInt(process.env.VIDEO_HEARTBEAT_INTERVAL || String(60 * 1000), 10),
  // Enable audit logging for HIPAA compliance
  enableAuditLogging: process.env.ENABLE_AUDIT_LOGGING !== 'false',
};

/**
 * Firebase configuration
 */
export const firebaseConfig = {
  // Firebase project ID
  projectId: process.env.FIREBASE_PROJECT_ID,
  // Path to service account key file (for server-side)
  serviceAccountPath: process.env.FIREBASE_SERVICE_ACCOUNT_PATH,
  // Service account key JSON (alternative to path)
  serviceAccountJson: process.env.FIREBASE_SERVICE_ACCOUNT_JSON,
};

/**
 * Redis configuration for session state storage
 * Using Redis instead of express-session's MemoryStore for production
 */
export const redisConfig = {
  host: process.env.REDIS_HOST || 'localhost',
  port: parseInt(process.env.REDIS_PORT || '6379', 10),
  password: process.env.REDIS_PASSWORD,
  db: parseInt(process.env.REDIS_DB || '0', 10),
  keyPrefix: process.env.REDIS_KEY_PREFIX || 'session:activity:',
  // TTL should be longer than max session duration for cleanup
  ttl: parseInt(process.env.REDIS_TTL || String(14 * DAY / 1000), 10),
};

/**
 * Validate configuration on startup
 */
export function validateConfig(): void {
  const errors: string[] = [];

  // Validate Firebase config
  if (!firebaseConfig.projectId) {
    errors.push('FIREBASE_PROJECT_ID is required');
  }
  if (!firebaseConfig.serviceAccountPath && !firebaseConfig.serviceAccountJson) {
    errors.push('Either FIREBASE_SERVICE_ACCOUNT_PATH or FIREBASE_SERVICE_ACCOUNT_JSON is required');
  }

  // Validate session config
  if (defaultSessionConfig.maxSessionDuration > 14 * DAY) {
    errors.push('MAX_SESSION_DURATION cannot exceed 14 days (Firebase limitation)');
  }
  if (defaultSessionConfig.inactivityTimeout < 1 * MINUTE) {
    errors.push('INACTIVITY_TIMEOUT should be at least 1 minute');
  }

  // Validate HIPAA config
  if (hipaaLogoffConfig.standardTimeout > 30 * MINUTE) {
    console.warn('Warning: HIPAA_STANDARD_TIMEOUT exceeds recommended 15-30 minutes');
  }
  if (hipaaLogoffConfig.videoHeartbeatInterval > 2 * MINUTE) {
    console.warn('Warning: VIDEO_HEARTBEAT_INTERVAL exceeds recommended 60-120 seconds');
  }

  if (errors.length > 0) {
    throw new Error(`Configuration validation failed:\n${errors.join('\n')}`);
  }
}

export default {
  session: defaultSessionConfig,
  hipaa: hipaaLogoffConfig,
  firebase: firebaseConfig,
  redis: redisConfig,
  validateConfig,
};
