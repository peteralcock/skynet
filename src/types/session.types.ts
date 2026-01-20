/**
 * Session and activity tracking types for HIPAA-compliant session management
 */

export interface SessionConfig {
  /** Session cookie name */
  cookieName: string;
  /** Maximum session duration in milliseconds (Firebase max: 14 days) */
  maxSessionDuration: number;
  /** Inactivity timeout in milliseconds before automatic logoff */
  inactivityTimeout: number;
  /** Grace period after inactivity warning before logoff (ms) */
  warningGracePeriod: number;
  /** Whether to use secure cookies (HTTPS only) */
  secureCookie: boolean;
  /** Cookie domain */
  cookieDomain?: string;
  /** Cookie path */
  cookiePath: string;
  /** SameSite cookie attribute */
  sameSite: 'strict' | 'lax' | 'none';
}

export interface ActivityState {
  /** User ID */
  userId: string;
  /** Session ID */
  sessionId: string;
  /** Timestamp of last activity (ms since epoch) */
  lastActivity: number;
  /** Type of last activity */
  lastActivityType: ActivityType;
  /** Whether user is in an active video session */
  inVideoSession: boolean;
  /** Video session start time if applicable */
  videoSessionStart?: number;
  /** Whether user has been warned about impending logoff */
  warningIssued: boolean;
  /** Timestamp when warning was issued */
  warningIssuedAt?: number;
}

export type ActivityType =
  | 'mouse_move'
  | 'mouse_click'
  | 'keyboard'
  | 'scroll'
  | 'touch'
  | 'video_interaction'
  | 'focus'
  | 'visibility_change'
  | 'heartbeat';

export interface ActivityEvent {
  /** Type of activity */
  type: ActivityType;
  /** Timestamp of the activity */
  timestamp: number;
  /** Additional metadata */
  metadata?: Record<string, unknown>;
}

export interface SessionInfo {
  /** Session ID */
  sessionId: string;
  /** User ID from Firebase */
  userId: string;
  /** User email if available */
  email?: string;
  /** Session creation time */
  createdAt: number;
  /** Session expiration time */
  expiresAt: number;
  /** Firebase auth time */
  authTime: number;
  /** Custom claims from Firebase token */
  customClaims?: Record<string, unknown>;
  /** Whether session is currently active */
  isActive: boolean;
  /** Last activity timestamp */
  lastActivity: number;
  /** IP address of session creation */
  ipAddress?: string;
  /** User agent of session creation */
  userAgent?: string;
}

export interface SessionValidationResult {
  /** Whether the session is valid */
  isValid: boolean;
  /** Session info if valid */
  session?: SessionInfo;
  /** Error code if invalid */
  errorCode?: SessionErrorCode;
  /** Error message if invalid */
  errorMessage?: string;
  /** Whether session needs refresh */
  needsRefresh?: boolean;
  /** Whether user should be warned about impending logoff */
  shouldWarn?: boolean;
  /** Time remaining until logoff (ms) */
  timeUntilLogoff?: number;
}

export type SessionErrorCode =
  | 'SESSION_EXPIRED'
  | 'SESSION_REVOKED'
  | 'SESSION_INVALID'
  | 'SESSION_NOT_FOUND'
  | 'INACTIVITY_TIMEOUT'
  | 'TOKEN_VERIFICATION_FAILED'
  | 'INTERNAL_ERROR';

export interface LogoffReason {
  code: SessionErrorCode | 'MANUAL_LOGOUT' | 'ADMIN_FORCED';
  message: string;
  timestamp: number;
}

export interface VideoSessionState {
  /** Whether a video session is active */
  isActive: boolean;
  /** Video session ID if active */
  sessionId?: string;
  /** Start time of video session */
  startTime?: number;
  /** Last video interaction time */
  lastInteraction?: number;
}

/**
 * Configuration for HIPAA-compliant automatic logoff
 * Based on 45 CFR § 164.312(a)(2)(iii)
 */
export interface HIPAALogoffConfig {
  /**
   * Standard inactivity timeout (default: 15 minutes)
   * HIPAA recommends 5-15 minutes for shared/accessible areas
   */
  standardTimeout: number;
  /**
   * Extended timeout for video sessions (default: 30 minutes)
   * Video sessions may have longer periods without mouse/keyboard activity
   */
  videoSessionTimeout: number;
  /**
   * Warning period before logoff (default: 2 minutes)
   * Allows user to extend session if still present
   */
  warningPeriod: number;
  /**
   * Minimum heartbeat interval for video sessions (default: 60 seconds)
   * Video sessions should send periodic heartbeats
   */
  videoHeartbeatInterval: number;
  /**
   * Whether to log all session events for audit trail
   */
  enableAuditLogging: boolean;
}
