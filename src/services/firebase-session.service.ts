import * as admin from 'firebase-admin';
import { Response, Request } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { defaultSessionConfig, firebaseConfig } from '../config/session.config';
import {
  SessionInfo,
  SessionValidationResult,
  SessionErrorCode,
} from '../types/session.types';
import { getSessionStore } from './session-store.service';

/**
 * Firebase Session Service
 *
 * Handles secure session management using Firebase's built-in session cookies.
 * This replaces the previous insecure approach that:
 * 1. Only verified the initial Firebase token
 * 2. Created a custom JWT that could be reverse-engineered
 * 3. Used express-session's MemoryStore (not production-ready)
 *
 * Key security improvements:
 * - Uses Firebase's session cookies which are cryptographically secure
 * - Verifies sessions on every request (not just at login)
 * - Supports token revocation
 * - Integrates with activity tracking for HIPAA compliance
 */
export class FirebaseSessionService {
  private app: admin.app.App;
  private auth: admin.auth.Auth;
  private initialized = false;

  constructor() {
    this.initializeFirebase();
    this.app = admin.app();
    this.auth = admin.auth(this.app);
  }

  /**
   * Initialize Firebase Admin SDK
   */
  private initializeFirebase(): void {
    if (admin.apps.length > 0) {
      this.initialized = true;
      return;
    }

    try {
      let credential: admin.credential.Credential;

      if (firebaseConfig.serviceAccountJson) {
        // Parse service account from JSON string (e.g., from env var)
        const serviceAccount = JSON.parse(firebaseConfig.serviceAccountJson);
        credential = admin.credential.cert(serviceAccount);
      } else if (firebaseConfig.serviceAccountPath) {
        // Load service account from file path
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const serviceAccount = require(firebaseConfig.serviceAccountPath);
        credential = admin.credential.cert(serviceAccount);
      } else {
        throw new Error('No Firebase credentials configured');
      }

      admin.initializeApp({
        credential,
        projectId: firebaseConfig.projectId,
      });

      this.initialized = true;
      console.log('Firebase Admin SDK initialized successfully');
    } catch (error) {
      console.error('Failed to initialize Firebase Admin SDK:', error);
      throw error;
    }
  }

  /**
   * Create a session cookie from a Firebase ID token
   *
   * This should be called after the user signs in on the client side.
   * The client sends the ID token, and we create a secure session cookie.
   */
  async createSessionCookie(
    idToken: string,
    req: Request,
    res: Response
  ): Promise<SessionInfo> {
    // Verify the ID token first
    const decodedToken = await this.auth.verifyIdToken(idToken, true);

    // Check token age - reject if too old (prevents token theft)
    const authTime = decodedToken.auth_time * 1000;
    const now = Date.now();
    const maxTokenAge = 5 * 60 * 1000; // 5 minutes

    if (now - authTime > maxTokenAge) {
      throw new Error('ID token is too old. Please sign in again.');
    }

    // Create the session cookie
    // Firebase allows max 14 days, we use the configured duration
    const expiresIn = defaultSessionConfig.maxSessionDuration;
    const sessionCookie = await this.auth.createSessionCookie(idToken, { expiresIn });

    // Generate a unique session ID for activity tracking
    const sessionId = uuidv4();

    // Create session info
    const sessionInfo: SessionInfo = {
      sessionId,
      userId: decodedToken.uid,
      email: decodedToken.email,
      createdAt: now,
      expiresAt: now + expiresIn,
      authTime,
      customClaims: decodedToken,
      isActive: true,
      lastActivity: now,
      ipAddress: this.getClientIp(req),
      userAgent: req.headers['user-agent'],
    };

    // Store session info and activity state
    const store = getSessionStore();
    await store.storeSessionInfo(sessionInfo);
    await store.createActivityState(sessionId, decodedToken.uid);

    // Set the session cookie
    this.setSessionCookie(res, sessionCookie, sessionId);

    return sessionInfo;
  }

  /**
   * Set the session cookie on the response
   */
  private setSessionCookie(
    res: Response,
    sessionCookie: string,
    sessionId: string
  ): void {
    const config = defaultSessionConfig;

    // Set the Firebase session cookie
    res.cookie(config.cookieName, sessionCookie, {
      maxAge: config.maxSessionDuration,
      httpOnly: true,
      secure: config.secureCookie,
      domain: config.cookieDomain,
      path: config.cookiePath,
      sameSite: config.sameSite,
    });

    // Set a separate session ID cookie for activity tracking
    // This is NOT used for authentication, only for activity state lookup
    res.cookie(`${config.cookieName}_sid`, sessionId, {
      maxAge: config.maxSessionDuration,
      httpOnly: true,
      secure: config.secureCookie,
      domain: config.cookieDomain,
      path: config.cookiePath,
      sameSite: config.sameSite,
    });
  }

  /**
   * Verify a session cookie
   *
   * This should be called on every authenticated request.
   * It verifies the Firebase session cookie and checks activity state.
   */
  async verifySession(req: Request): Promise<SessionValidationResult> {
    const config = defaultSessionConfig;
    const sessionCookie = req.cookies?.[config.cookieName];
    const sessionId = req.cookies?.[`${config.cookieName}_sid`];

    if (!sessionCookie) {
      return {
        isValid: false,
        errorCode: 'SESSION_NOT_FOUND',
        errorMessage: 'No session cookie found',
      };
    }

    try {
      // Verify the Firebase session cookie
      // checkRevoked: true ensures we catch revoked tokens
      const decodedClaims = await this.auth.verifySessionCookie(
        sessionCookie,
        true // checkRevoked
      );

      // Get session info from store
      const store = getSessionStore();
      let sessionInfo = sessionId ? await store.getSessionInfo(sessionId) : null;

      // If session info not found, create it (migration case)
      if (!sessionInfo && sessionId) {
        sessionInfo = {
          sessionId,
          userId: decodedClaims.uid,
          email: decodedClaims.email,
          createdAt: decodedClaims.auth_time * 1000,
          expiresAt: decodedClaims.exp * 1000,
          authTime: decodedClaims.auth_time * 1000,
          customClaims: decodedClaims,
          isActive: true,
          lastActivity: Date.now(),
          ipAddress: this.getClientIp(req),
          userAgent: req.headers['user-agent'],
        };
        await store.storeSessionInfo(sessionInfo);
        await store.createActivityState(sessionId, decodedClaims.uid);
      }

      // Update session info with latest activity
      if (sessionInfo) {
        const activityState = await store.getActivityState(sessionId);
        if (activityState) {
          sessionInfo.lastActivity = activityState.lastActivity;
        }
      }

      return {
        isValid: true,
        session: sessionInfo || {
          sessionId: sessionId || 'unknown',
          userId: decodedClaims.uid,
          email: decodedClaims.email,
          createdAt: decodedClaims.auth_time * 1000,
          expiresAt: decodedClaims.exp * 1000,
          authTime: decodedClaims.auth_time * 1000,
          isActive: true,
          lastActivity: Date.now(),
        },
      };
    } catch (error) {
      return this.handleVerificationError(error);
    }
  }

  /**
   * Handle verification errors
   */
  private handleVerificationError(error: unknown): SessionValidationResult {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';

    if (errorMessage.includes('expired')) {
      return {
        isValid: false,
        errorCode: 'SESSION_EXPIRED',
        errorMessage: 'Session has expired. Please sign in again.',
      };
    }

    if (errorMessage.includes('revoked')) {
      return {
        isValid: false,
        errorCode: 'SESSION_REVOKED',
        errorMessage: 'Session has been revoked. Please sign in again.',
      };
    }

    return {
      isValid: false,
      errorCode: 'TOKEN_VERIFICATION_FAILED',
      errorMessage: `Session verification failed: ${errorMessage}`,
    };
  }

  /**
   * Clear session cookies and delete session state
   */
  async clearSession(
    req: Request,
    res: Response,
    reason?: string
  ): Promise<void> {
    const config = defaultSessionConfig;
    const sessionId = req.cookies?.[`${config.cookieName}_sid`];

    // Clear cookies
    res.clearCookie(config.cookieName, {
      path: config.cookiePath,
      domain: config.cookieDomain,
    });
    res.clearCookie(`${config.cookieName}_sid`, {
      path: config.cookiePath,
      domain: config.cookieDomain,
    });

    // Delete session from store
    if (sessionId) {
      const store = getSessionStore();
      await store.deleteSession(sessionId);
    }

    if (reason) {
      console.log(`Session cleared: ${reason}`);
    }
  }

  /**
   * Revoke all sessions for a user
   *
   * This should be called when:
   * - User changes password
   * - Admin forces logout
   * - Security incident detected
   */
  async revokeAllUserSessions(userId: string): Promise<void> {
    // Revoke Firebase refresh tokens
    await this.auth.revokeRefreshTokens(userId);

    // Delete all session states from store
    const store = getSessionStore();
    const deletedSessions = await store.deleteAllUserSessions(userId);

    console.log(
      `Revoked all sessions for user ${userId}. Deleted ${deletedSessions.length} session states.`
    );
  }

  /**
   * Get user info from Firebase
   */
  async getUser(userId: string): Promise<admin.auth.UserRecord | null> {
    try {
      return await this.auth.getUser(userId);
    } catch {
      return null;
    }
  }

  /**
   * Extract client IP address from request
   */
  private getClientIp(req: Request): string {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string') {
      return forwarded.split(',')[0].trim();
    }
    return req.ip || req.socket.remoteAddress || 'unknown';
  }

  /**
   * Get Firebase Auth instance for direct access
   */
  getAuth(): admin.auth.Auth {
    return this.auth;
  }

  /**
   * Check if service is initialized
   */
  isInitialized(): boolean {
    return this.initialized;
  }
}

// Singleton instance
let serviceInstance: FirebaseSessionService | null = null;

export function getFirebaseSessionService(): FirebaseSessionService {
  if (!serviceInstance) {
    serviceInstance = new FirebaseSessionService();
  }
  return serviceInstance;
}

export default FirebaseSessionService;
