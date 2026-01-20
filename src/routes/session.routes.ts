import { Router, Request, Response } from 'express';
import { getFirebaseSessionService } from '../services/firebase-session.service';
import { getActivityTrackerService } from '../services/activity-tracker.service';
import { requireAuth, AuthenticatedRequest } from '../middleware/auth.middleware';
import { hipaaLogoffConfig } from '../config/session.config';
import { ActivityEvent } from '../types/session.types';

const router = Router();

/**
 * Session Routes
 *
 * These endpoints handle:
 * - Session creation (login)
 * - Session verification
 * - Session termination (logout)
 * - Activity tracking
 * - Video session management
 */

/**
 * POST /api/session/login
 *
 * Creates a new session from a Firebase ID token.
 * Called after client-side Firebase authentication.
 *
 * Request body:
 * - idToken: Firebase ID token from client
 *
 * Response:
 * - Session info on success
 * - Sets httpOnly session cookies
 */
router.post('/login', async (req: Request, res: Response) => {
  try {
    const { idToken } = req.body;

    if (!idToken || typeof idToken !== 'string') {
      res.status(400).json({
        error: 'INVALID_REQUEST',
        message: 'ID token is required',
      });
      return;
    }

    const firebaseService = getFirebaseSessionService();
    const sessionInfo = await firebaseService.createSessionCookie(idToken, req, res);

    if (hipaaLogoffConfig.enableAuditLogging) {
      console.log(
        `Session created: user ${sessionInfo.userId}, ` +
        `session ${sessionInfo.sessionId}, ` +
        `IP: ${sessionInfo.ipAddress}`
      );
    }

    res.status(200).json({
      success: true,
      session: {
        sessionId: sessionInfo.sessionId,
        userId: sessionInfo.userId,
        email: sessionInfo.email,
        expiresAt: sessionInfo.expiresAt,
      },
      inactivityTimeout: hipaaLogoffConfig.standardTimeout,
      warningPeriod: hipaaLogoffConfig.warningPeriod,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('Session login error:', message);

    if (message.includes('too old')) {
      res.status(401).json({
        error: 'TOKEN_EXPIRED',
        message: 'ID token has expired. Please sign in again.',
      });
      return;
    }

    res.status(401).json({
      error: 'AUTHENTICATION_FAILED',
      message: 'Failed to create session',
    });
  }
});

/**
 * POST /api/session/logout
 *
 * Terminates the current session.
 * Clears session cookies and activity state.
 */
router.post('/logout', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const firebaseService = getFirebaseSessionService();

    if (hipaaLogoffConfig.enableAuditLogging) {
      console.log(
        `Session logout: user ${req.userId}, ` +
        `session ${req.sessionId}, ` +
        `IP: ${req.ip}`
      );
    }

    await firebaseService.clearSession(req, res, 'User logout');

    res.status(200).json({
      success: true,
      message: 'Successfully logged out',
    });
  } catch (error) {
    console.error('Session logout error:', error);
    res.status(500).json({
      error: 'LOGOUT_FAILED',
      message: 'Failed to logout',
    });
  }
});

/**
 * GET /api/session/verify
 *
 * Verifies the current session is valid.
 * Returns session info and time remaining.
 */
router.get('/verify', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const activityService = getActivityTrackerService();
    const sessionId = req.sessionId;

    if (!sessionId) {
      res.status(401).json({
        error: 'SESSION_NOT_FOUND',
        message: 'No session found',
      });
      return;
    }

    const activityResult = await activityService.checkInactivity(sessionId);

    res.status(200).json({
      valid: activityResult.isValid,
      session: req.session ? {
        sessionId: req.session.sessionId,
        userId: req.session.userId,
        email: req.session.email,
        expiresAt: req.session.expiresAt,
      } : null,
      timeUntilLogoff: activityResult.timeUntilLogoff,
      warningActive: activityResult.shouldWarn,
    });
  } catch (error) {
    console.error('Session verify error:', error);
    res.status(500).json({
      error: 'VERIFICATION_FAILED',
      message: 'Failed to verify session',
    });
  }
});

/**
 * POST /api/session/activity
 *
 * Records user activity to prevent inactivity timeout.
 * Should be called periodically from the client.
 *
 * Request body:
 * - events: Array of activity events
 *
 * Response:
 * - Updated session status
 * - Time remaining until logoff
 */
router.post('/activity', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { events } = req.body as { events?: ActivityEvent[] };
    const sessionId = req.sessionId;

    if (!sessionId) {
      res.status(401).json({
        error: 'SESSION_NOT_FOUND',
        message: 'No session found',
      });
      return;
    }

    const activityService = getActivityTrackerService();

    if (events && Array.isArray(events) && events.length > 0) {
      await activityService.processBatchActivity(sessionId, events);
    } else {
      // Default to 'heartbeat' if no specific events
      await activityService.recordActivity(sessionId, 'heartbeat');
    }

    const result = await activityService.checkInactivity(sessionId);

    res.status(200).json({
      success: true,
      timeUntilLogoff: result.timeUntilLogoff,
      warningActive: result.shouldWarn,
    });
  } catch (error) {
    console.error('Activity tracking error:', error);
    res.status(500).json({
      error: 'ACTIVITY_TRACKING_FAILED',
      message: 'Failed to record activity',
    });
  }
});

/**
 * POST /api/session/extend
 *
 * Explicitly extends the session (e.g., when user clicks "Stay logged in").
 * Resets the inactivity timer.
 */
router.post('/extend', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const sessionId = req.sessionId;

    if (!sessionId) {
      res.status(401).json({
        error: 'SESSION_NOT_FOUND',
        message: 'No session found',
      });
      return;
    }

    const activityService = getActivityTrackerService();
    const result = await activityService.extendSession(sessionId);

    if (hipaaLogoffConfig.enableAuditLogging) {
      console.log(
        `Session extended: user ${req.userId}, session ${sessionId}`
      );
    }

    res.status(200).json({
      success: true,
      timeUntilLogoff: result.timeUntilLogoff,
    });
  } catch (error) {
    console.error('Session extend error:', error);
    res.status(500).json({
      error: 'EXTEND_FAILED',
      message: 'Failed to extend session',
    });
  }
});

/**
 * POST /api/session/video/start
 *
 * Notifies the server that a video session has started.
 * This enables extended inactivity timeout for video sessions.
 *
 * Request body:
 * - videoSessionId: Identifier for the video session
 */
router.post('/video/start', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { videoSessionId } = req.body;
    const sessionId = req.sessionId;

    if (!sessionId) {
      res.status(401).json({
        error: 'SESSION_NOT_FOUND',
        message: 'No session found',
      });
      return;
    }

    if (!videoSessionId || typeof videoSessionId !== 'string') {
      res.status(400).json({
        error: 'INVALID_REQUEST',
        message: 'Video session ID is required',
      });
      return;
    }

    const activityService = getActivityTrackerService();
    await activityService.startVideoSession(sessionId, videoSessionId);

    res.status(200).json({
      success: true,
      message: 'Video session started',
      inactivityTimeout: hipaaLogoffConfig.videoSessionTimeout,
      heartbeatInterval: hipaaLogoffConfig.videoHeartbeatInterval,
    });
  } catch (error) {
    console.error('Video session start error:', error);
    res.status(500).json({
      error: 'VIDEO_SESSION_FAILED',
      message: 'Failed to start video session',
    });
  }
});

/**
 * POST /api/session/video/end
 *
 * Notifies the server that a video session has ended.
 * Reverts to standard inactivity timeout.
 */
router.post('/video/end', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const sessionId = req.sessionId;

    if (!sessionId) {
      res.status(401).json({
        error: 'SESSION_NOT_FOUND',
        message: 'No session found',
      });
      return;
    }

    const activityService = getActivityTrackerService();
    await activityService.endVideoSession(sessionId);

    res.status(200).json({
      success: true,
      message: 'Video session ended',
      inactivityTimeout: hipaaLogoffConfig.standardTimeout,
    });
  } catch (error) {
    console.error('Video session end error:', error);
    res.status(500).json({
      error: 'VIDEO_SESSION_FAILED',
      message: 'Failed to end video session',
    });
  }
});

/**
 * POST /api/session/video/heartbeat
 *
 * Heartbeat for video sessions.
 * Must be called at regular intervals during video sessions.
 */
router.post('/video/heartbeat', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const sessionId = req.sessionId;

    if (!sessionId) {
      res.status(401).json({
        error: 'SESSION_NOT_FOUND',
        message: 'No session found',
      });
      return;
    }

    const activityService = getActivityTrackerService();
    const result = await activityService.processVideoHeartbeat(sessionId);

    if (!result.isValid) {
      res.status(400).json({
        error: result.errorCode,
        message: result.errorMessage,
      });
      return;
    }

    res.status(200).json({
      success: true,
      timeUntilLogoff: result.timeUntilLogoff,
    });
  } catch (error) {
    console.error('Video heartbeat error:', error);
    res.status(500).json({
      error: 'HEARTBEAT_FAILED',
      message: 'Failed to process heartbeat',
    });
  }
});

export default router;
