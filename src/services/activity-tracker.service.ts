import { Request, Response } from 'express';
import { defaultSessionConfig, hipaaLogoffConfig } from '../config/session.config';
import { getSessionStore } from './session-store.service';
import { getFirebaseSessionService } from './firebase-session.service';
import {
  ActivityType,
  ActivityEvent,
  SessionValidationResult,
  ActivityState,
} from '../types/session.types';

/**
 * Activity Tracker Service
 *
 * Tracks user activity for HIPAA-compliant automatic logoff.
 *
 * Key features:
 * - Tracks mouse, keyboard, scroll, and touch events
 * - Handles video session state with extended timeout
 * - Issues warnings before automatic logoff
 * - Supports heartbeat mechanism for video sessions
 *
 * HIPAA § 164.312(a)(2)(iii) requires automatic logoff after inactivity.
 * However, we must handle cases where users are:
 * - Actively using the application (standard activity)
 * - In a video session (may not interact but are still present)
 * - Casually viewing content (might not move mouse but are still looking)
 */
export class ActivityTrackerService {
  /**
   * Record user activity
   */
  async recordActivity(
    sessionId: string,
    activityType: ActivityType
  ): Promise<ActivityState | null> {
    const store = getSessionStore();
    return store.updateActivity(sessionId, activityType);
  }

  /**
   * Process batch of activity events from client
   * This is more efficient than sending individual events
   */
  async processBatchActivity(
    sessionId: string,
    events: ActivityEvent[]
  ): Promise<ActivityState | null> {
    if (events.length === 0) return null;

    // Find the most recent event
    const sortedEvents = [...events].sort((a, b) => b.timestamp - a.timestamp);
    const mostRecent = sortedEvents[0];

    return this.recordActivity(sessionId, mostRecent.type);
  }

  /**
   * Check if session should be logged off due to inactivity
   *
   * Returns a validation result with:
   * - Whether session is still valid
   * - Whether a warning should be shown
   * - Time remaining until logoff
   */
  async checkInactivity(sessionId: string): Promise<SessionValidationResult> {
    const store = getSessionStore();
    const activityState = await store.getActivityState(sessionId);

    if (!activityState) {
      return {
        isValid: false,
        errorCode: 'SESSION_NOT_FOUND',
        errorMessage: 'Session activity state not found',
      };
    }

    const now = Date.now();
    const lastActivity = activityState.lastActivity;

    // Determine applicable timeout based on video session state
    const timeout = activityState.inVideoSession
      ? hipaaLogoffConfig.videoSessionTimeout
      : hipaaLogoffConfig.standardTimeout;

    const timeSinceActivity = now - lastActivity;
    const timeUntilLogoff = timeout - timeSinceActivity;
    const warningThreshold = hipaaLogoffConfig.warningPeriod;

    // Check if session has exceeded timeout
    if (timeUntilLogoff <= 0) {
      return {
        isValid: false,
        errorCode: 'INACTIVITY_TIMEOUT',
        errorMessage: 'Session timed out due to inactivity',
        timeUntilLogoff: 0,
      };
    }

    // Check if warning should be issued
    const shouldWarn = timeUntilLogoff <= warningThreshold && !activityState.warningIssued;

    if (shouldWarn) {
      // Mark warning as issued
      await store.setWarningIssued(sessionId);
    }

    // Get session info for the response
    const sessionInfo = await store.getSessionInfo(sessionId);

    return {
      isValid: true,
      session: sessionInfo || undefined,
      shouldWarn: shouldWarn || activityState.warningIssued,
      timeUntilLogoff,
    };
  }

  /**
   * Start a video session for the user
   * Video sessions have extended inactivity timeout
   */
  async startVideoSession(sessionId: string, videoSessionId: string): Promise<void> {
    const store = getSessionStore();
    await store.startVideoSession(sessionId, videoSessionId);

    if (hipaaLogoffConfig.enableAuditLogging) {
      console.log(`Video session started: user session ${sessionId}, video ${videoSessionId}`);
    }
  }

  /**
   * End a video session
   */
  async endVideoSession(sessionId: string): Promise<void> {
    const store = getSessionStore();
    await store.endVideoSession(sessionId);

    if (hipaaLogoffConfig.enableAuditLogging) {
      console.log(`Video session ended: user session ${sessionId}`);
    }
  }

  /**
   * Process video session heartbeat
   *
   * Video sessions must send heartbeats at regular intervals to indicate
   * the user is still present, even without mouse/keyboard activity.
   * This is critical for the video conference use case mentioned in requirements.
   */
  async processVideoHeartbeat(sessionId: string): Promise<SessionValidationResult> {
    const store = getSessionStore();
    const activityState = await store.getActivityState(sessionId);

    if (!activityState) {
      return {
        isValid: false,
        errorCode: 'SESSION_NOT_FOUND',
        errorMessage: 'Session not found',
      };
    }

    if (!activityState.inVideoSession) {
      return {
        isValid: false,
        errorCode: 'SESSION_INVALID',
        errorMessage: 'No active video session',
      };
    }

    // Update heartbeat
    await store.updateVideoHeartbeat(sessionId);

    // Return updated inactivity check
    return this.checkInactivity(sessionId);
  }

  /**
   * Get current activity state
   */
  async getActivityState(sessionId: string): Promise<ActivityState | null> {
    const store = getSessionStore();
    return store.getActivityState(sessionId);
  }

  /**
   * Get session ID from request
   */
  getSessionIdFromRequest(req: Request): string | null {
    const config = defaultSessionConfig;
    return req.cookies?.[`${config.cookieName}_sid`] || null;
  }

  /**
   * Handle automatic logoff
   *
   * Called when inactivity timeout is reached.
   * Clears session and returns appropriate response.
   */
  async handleAutomaticLogoff(
    req: Request,
    res: Response
  ): Promise<void> {
    const sessionId = this.getSessionIdFromRequest(req);

    if (hipaaLogoffConfig.enableAuditLogging && sessionId) {
      const store = getSessionStore();
      const activityState = await store.getActivityState(sessionId);
      console.log(
        `Automatic logoff triggered: session ${sessionId}, ` +
        `last activity type: ${activityState?.lastActivityType}, ` +
        `in video: ${activityState?.inVideoSession}`
      );
    }

    const firebaseService = getFirebaseSessionService();
    await firebaseService.clearSession(req, res, 'Inactivity timeout (HIPAA compliance)');

    res.status(401).json({
      error: 'SESSION_TIMEOUT',
      message: 'Your session has been terminated due to inactivity.',
      code: 'INACTIVITY_TIMEOUT',
    });
  }

  /**
   * Extend session on user activity
   *
   * Called by the activity endpoint when the client reports activity.
   * Resets the inactivity timer.
   */
  async extendSession(sessionId: string): Promise<SessionValidationResult> {
    const store = getSessionStore();
    const activityState = await store.getActivityState(sessionId);

    if (!activityState) {
      return {
        isValid: false,
        errorCode: 'SESSION_NOT_FOUND',
        errorMessage: 'Session not found',
      };
    }

    // Update activity to current time
    await store.updateActivity(sessionId, 'focus');

    return {
      isValid: true,
      timeUntilLogoff: activityState.inVideoSession
        ? hipaaLogoffConfig.videoSessionTimeout
        : hipaaLogoffConfig.standardTimeout,
    };
  }
}

// Singleton instance
let serviceInstance: ActivityTrackerService | null = null;

export function getActivityTrackerService(): ActivityTrackerService {
  if (!serviceInstance) {
    serviceInstance = new ActivityTrackerService();
  }
  return serviceInstance;
}

export default ActivityTrackerService;
