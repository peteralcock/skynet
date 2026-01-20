import Redis from 'ioredis';
import { v4 as uuidv4 } from 'uuid';
import { redisConfig } from '../config/session.config';
import {
  ActivityState,
  SessionInfo,
  ActivityType,
  VideoSessionState,
} from '../types/session.types';

/**
 * Redis-based session activity store
 *
 * This replaces the problematic express-session MemoryStore with a
 * production-ready Redis store for tracking session activity state.
 *
 * Key design decisions:
 * - Separate from Firebase session cookies (which handle authentication)
 * - Tracks activity state for HIPAA inactivity timeout
 * - Supports horizontal scaling across multiple server instances
 * - Includes TTL for automatic cleanup
 */
export class SessionStore {
  private redis: Redis;
  private keyPrefix: string;
  private ttl: number;

  constructor() {
    this.redis = new Redis({
      host: redisConfig.host,
      port: redisConfig.port,
      password: redisConfig.password,
      db: redisConfig.db,
      retryStrategy: (times) => {
        // Exponential backoff with max 30 second delay
        return Math.min(times * 100, 30000);
      },
    });
    this.keyPrefix = redisConfig.keyPrefix;
    this.ttl = redisConfig.ttl;

    this.redis.on('error', (err) => {
      console.error('Redis connection error:', err);
    });

    this.redis.on('connect', () => {
      console.log('Connected to Redis for session activity storage');
    });
  }

  /**
   * Generate a unique session ID
   */
  generateSessionId(): string {
    return uuidv4();
  }

  /**
   * Get the Redis key for an activity state
   */
  private getActivityKey(sessionId: string): string {
    return `${this.keyPrefix}activity:${sessionId}`;
  }

  /**
   * Get the Redis key for session info
   */
  private getSessionKey(sessionId: string): string {
    return `${this.keyPrefix}session:${sessionId}`;
  }

  /**
   * Get the Redis key for user's active sessions
   */
  private getUserSessionsKey(userId: string): string {
    return `${this.keyPrefix}user:${userId}:sessions`;
  }

  /**
   * Get the Redis key for video session state
   */
  private getVideoSessionKey(sessionId: string): string {
    return `${this.keyPrefix}video:${sessionId}`;
  }

  /**
   * Create a new activity state for a session
   */
  async createActivityState(sessionId: string, userId: string): Promise<ActivityState> {
    const now = Date.now();
    const state: ActivityState = {
      userId,
      sessionId,
      lastActivity: now,
      lastActivityType: 'focus',
      inVideoSession: false,
      warningIssued: false,
    };

    await this.redis.setex(
      this.getActivityKey(sessionId),
      this.ttl,
      JSON.stringify(state)
    );

    // Add session to user's active sessions set
    await this.redis.sadd(this.getUserSessionsKey(userId), sessionId);

    return state;
  }

  /**
   * Get activity state for a session
   */
  async getActivityState(sessionId: string): Promise<ActivityState | null> {
    const data = await this.redis.get(this.getActivityKey(sessionId));
    if (!data) return null;
    return JSON.parse(data);
  }

  /**
   * Update activity state (called on user activity)
   */
  async updateActivity(
    sessionId: string,
    activityType: ActivityType
  ): Promise<ActivityState | null> {
    const state = await this.getActivityState(sessionId);
    if (!state) return null;

    const now = Date.now();
    state.lastActivity = now;
    state.lastActivityType = activityType;

    // Clear warning if user is active
    if (state.warningIssued) {
      state.warningIssued = false;
      state.warningIssuedAt = undefined;
    }

    // Refresh TTL and save
    await this.redis.setex(
      this.getActivityKey(sessionId),
      this.ttl,
      JSON.stringify(state)
    );

    return state;
  }

  /**
   * Set warning issued flag
   */
  async setWarningIssued(sessionId: string): Promise<void> {
    const state = await this.getActivityState(sessionId);
    if (!state) return;

    state.warningIssued = true;
    state.warningIssuedAt = Date.now();

    await this.redis.setex(
      this.getActivityKey(sessionId),
      this.ttl,
      JSON.stringify(state)
    );
  }

  /**
   * Start a video session
   */
  async startVideoSession(sessionId: string, videoSessionId: string): Promise<void> {
    const state = await this.getActivityState(sessionId);
    if (!state) return;

    const now = Date.now();
    state.inVideoSession = true;
    state.videoSessionStart = now;
    state.lastActivity = now;
    state.lastActivityType = 'video_interaction';

    await this.redis.setex(
      this.getActivityKey(sessionId),
      this.ttl,
      JSON.stringify(state)
    );

    // Store video session state
    const videoState: VideoSessionState = {
      isActive: true,
      sessionId: videoSessionId,
      startTime: now,
      lastInteraction: now,
    };

    await this.redis.setex(
      this.getVideoSessionKey(sessionId),
      this.ttl,
      JSON.stringify(videoState)
    );
  }

  /**
   * End a video session
   */
  async endVideoSession(sessionId: string): Promise<void> {
    const state = await this.getActivityState(sessionId);
    if (!state) return;

    state.inVideoSession = false;
    state.videoSessionStart = undefined;
    state.lastActivity = Date.now();

    await this.redis.setex(
      this.getActivityKey(sessionId),
      this.ttl,
      JSON.stringify(state)
    );

    await this.redis.del(this.getVideoSessionKey(sessionId));
  }

  /**
   * Update video session heartbeat
   */
  async updateVideoHeartbeat(sessionId: string): Promise<void> {
    const state = await this.getActivityState(sessionId);
    if (!state || !state.inVideoSession) return;

    state.lastActivity = Date.now();
    state.lastActivityType = 'heartbeat';

    // Clear warning on heartbeat
    if (state.warningIssued) {
      state.warningIssued = false;
      state.warningIssuedAt = undefined;
    }

    await this.redis.setex(
      this.getActivityKey(sessionId),
      this.ttl,
      JSON.stringify(state)
    );

    // Update video session last interaction
    const videoData = await this.redis.get(this.getVideoSessionKey(sessionId));
    if (videoData) {
      const videoState: VideoSessionState = JSON.parse(videoData);
      videoState.lastInteraction = Date.now();
      await this.redis.setex(
        this.getVideoSessionKey(sessionId),
        this.ttl,
        JSON.stringify(videoState)
      );
    }
  }

  /**
   * Store session info
   */
  async storeSessionInfo(sessionInfo: SessionInfo): Promise<void> {
    await this.redis.setex(
      this.getSessionKey(sessionInfo.sessionId),
      this.ttl,
      JSON.stringify(sessionInfo)
    );
  }

  /**
   * Get session info
   */
  async getSessionInfo(sessionId: string): Promise<SessionInfo | null> {
    const data = await this.redis.get(this.getSessionKey(sessionId));
    if (!data) return null;
    return JSON.parse(data);
  }

  /**
   * Get all active sessions for a user
   */
  async getUserSessions(userId: string): Promise<string[]> {
    return await this.redis.smembers(this.getUserSessionsKey(userId));
  }

  /**
   * Delete a session (on logout or expiration)
   */
  async deleteSession(sessionId: string): Promise<void> {
    const state = await this.getActivityState(sessionId);
    if (state) {
      // Remove from user's sessions set
      await this.redis.srem(this.getUserSessionsKey(state.userId), sessionId);
    }

    // Delete all session-related keys
    await this.redis.del(
      this.getActivityKey(sessionId),
      this.getSessionKey(sessionId),
      this.getVideoSessionKey(sessionId)
    );
  }

  /**
   * Delete all sessions for a user (for force logout)
   */
  async deleteAllUserSessions(userId: string): Promise<string[]> {
    const sessionIds = await this.getUserSessions(userId);

    for (const sessionId of sessionIds) {
      await this.redis.del(
        this.getActivityKey(sessionId),
        this.getSessionKey(sessionId),
        this.getVideoSessionKey(sessionId)
      );
    }

    await this.redis.del(this.getUserSessionsKey(userId));

    return sessionIds;
  }

  /**
   * Get video session state
   */
  async getVideoSessionState(sessionId: string): Promise<VideoSessionState | null> {
    const data = await this.redis.get(this.getVideoSessionKey(sessionId));
    if (!data) return null;
    return JSON.parse(data);
  }

  /**
   * Close Redis connection
   */
  async close(): Promise<void> {
    await this.redis.quit();
  }
}

// Singleton instance
let storeInstance: SessionStore | null = null;

export function getSessionStore(): SessionStore {
  if (!storeInstance) {
    storeInstance = new SessionStore();
  }
  return storeInstance;
}

export default SessionStore;
