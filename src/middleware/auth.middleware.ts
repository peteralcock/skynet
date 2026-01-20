import { Request, Response, NextFunction } from 'express';
import { getFirebaseSessionService } from '../services/firebase-session.service';
import { getActivityTrackerService } from '../services/activity-tracker.service';
import { SessionInfo, SessionValidationResult } from '../types/session.types';
import { hipaaLogoffConfig } from '../config/session.config';

/**
 * Extended Request interface with session info
 */
export interface AuthenticatedRequest extends Request {
  session?: SessionInfo;
  sessionId?: string;
  userId?: string;
}

/**
 * Authentication Middleware
 *
 * This middleware replaces the previous insecure approach that:
 * 1. Only checked Firebase at login time
 * 2. Used a custom JWT that could be reverse-engineered
 *
 * Now we:
 * 1. Verify Firebase session cookie on EVERY request
 * 2. Check activity state for HIPAA inactivity timeout
 * 3. Properly handle session expiration and revocation
 */

/**
 * Main authentication middleware
 *
 * Verifies the Firebase session cookie and checks activity timeout.
 * Attaches session info to the request for downstream handlers.
 */
export function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  authenticateRequest(req, res)
    .then((result) => {
      if (!result.isValid) {
        handleAuthFailure(req, res, result);
        return;
      }

      // Attach session info to request
      req.session = result.session;
      req.sessionId = result.session?.sessionId;
      req.userId = result.session?.userId;

      // Check if warning should be sent
      if (result.shouldWarn) {
        res.setHeader('X-Session-Warning', 'true');
        res.setHeader('X-Session-Time-Remaining', String(result.timeUntilLogoff || 0));
      }

      next();
    })
    .catch((error) => {
      console.error('Authentication middleware error:', error);
      res.status(500).json({
        error: 'INTERNAL_ERROR',
        message: 'An error occurred during authentication',
      });
    });
}

/**
 * Authenticate request and check activity
 */
async function authenticateRequest(
  req: AuthenticatedRequest,
  res: Response
): Promise<SessionValidationResult> {
  const firebaseService = getFirebaseSessionService();
  const activityService = getActivityTrackerService();

  // Step 1: Verify Firebase session cookie
  const sessionResult = await firebaseService.verifySession(req);

  if (!sessionResult.isValid) {
    return sessionResult;
  }

  // Step 2: Check activity timeout (HIPAA compliance)
  const sessionId = activityService.getSessionIdFromRequest(req);

  if (!sessionId) {
    // Session ID cookie missing but Firebase session valid
    // This shouldn't happen normally, but handle gracefully
    return sessionResult;
  }

  const activityResult = await activityService.checkInactivity(sessionId);

  if (!activityResult.isValid) {
    // Inactivity timeout - clear session
    await firebaseService.clearSession(req, res, 'Inactivity timeout');
    return activityResult;
  }

  // Combine results
  return {
    isValid: true,
    session: sessionResult.session,
    shouldWarn: activityResult.shouldWarn,
    timeUntilLogoff: activityResult.timeUntilLogoff,
  };
}

/**
 * Handle authentication failure
 */
function handleAuthFailure(
  req: AuthenticatedRequest,
  res: Response,
  result: SessionValidationResult
): void {
  const statusCode = getStatusCodeForError(result.errorCode);

  // Log authentication failure for audit
  if (hipaaLogoffConfig.enableAuditLogging) {
    console.log(
      `Auth failure: ${result.errorCode} - ${result.errorMessage} - ` +
      `IP: ${req.ip} - Path: ${req.path}`
    );
  }

  res.status(statusCode).json({
    error: result.errorCode,
    message: result.errorMessage,
    ...(result.errorCode === 'INACTIVITY_TIMEOUT' && {
      reason: 'Your session was terminated due to inactivity for HIPAA compliance.',
    }),
  });
}

/**
 * Get HTTP status code for error type
 */
function getStatusCodeForError(errorCode?: string): number {
  switch (errorCode) {
    case 'SESSION_EXPIRED':
    case 'SESSION_REVOKED':
    case 'INACTIVITY_TIMEOUT':
      return 401;
    case 'SESSION_NOT_FOUND':
    case 'TOKEN_VERIFICATION_FAILED':
      return 401;
    case 'SESSION_INVALID':
      return 403;
    default:
      return 401;
  }
}

/**
 * Optional authentication middleware
 *
 * Attempts to authenticate but allows request to proceed even if not authenticated.
 * Useful for public endpoints that have optional enhanced functionality for logged-in users.
 */
export function optionalAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const firebaseService = getFirebaseSessionService();

  firebaseService.verifySession(req)
    .then((result) => {
      if (result.isValid && result.session) {
        req.session = result.session;
        req.sessionId = result.session.sessionId;
        req.userId = result.session.userId;
      }
      next();
    })
    .catch(() => {
      // Silently continue without authentication
      next();
    });
}

/**
 * Middleware to check if user has specific custom claims
 *
 * Use this for role-based access control.
 * Example: requireClaim('admin', true) - requires admin claim to be true
 */
export function requireClaim(claimKey: string, claimValue?: unknown) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.session) {
      res.status(401).json({
        error: 'UNAUTHORIZED',
        message: 'Authentication required',
      });
      return;
    }

    const claims = req.session.customClaims;
    if (!claims) {
      res.status(403).json({
        error: 'FORBIDDEN',
        message: 'Insufficient permissions',
      });
      return;
    }

    const hasClaimKey = claimKey in claims;
    const claimMatches = claimValue === undefined
      ? hasClaimKey
      : claims[claimKey] === claimValue;

    if (!claimMatches) {
      res.status(403).json({
        error: 'FORBIDDEN',
        message: 'Insufficient permissions',
      });
      return;
    }

    next();
  };
}

/**
 * Middleware to require HIPAA-covered entity access
 *
 * For endpoints that access PHI, require additional verification.
 */
export function requireHIPAAAccess(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  if (!req.session) {
    res.status(401).json({
      error: 'UNAUTHORIZED',
      message: 'Authentication required for HIPAA-protected resources',
    });
    return;
  }

  // Check for HIPAA access claim
  const claims = req.session.customClaims;
  const hasHIPAAAccess = claims?.hipaa_access === true ||
                         claims?.role === 'provider' ||
                         claims?.role === 'admin';

  if (!hasHIPAAAccess) {
    if (hipaaLogoffConfig.enableAuditLogging) {
      console.log(
        `HIPAA access denied: user ${req.userId} attempted to access ${req.path}`
      );
    }

    res.status(403).json({
      error: 'FORBIDDEN',
      message: 'HIPAA authorization required for this resource',
    });
    return;
  }

  // Log HIPAA resource access for audit trail
  if (hipaaLogoffConfig.enableAuditLogging) {
    console.log(
      `HIPAA resource accessed: user ${req.userId}, path ${req.path}, ` +
      `IP: ${req.ip}, timestamp: ${new Date().toISOString()}`
    );
  }

  next();
}

export default {
  requireAuth,
  optionalAuth,
  requireClaim,
  requireHIPAAAccess,
};
