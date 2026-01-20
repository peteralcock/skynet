/**
 * Client-Side Activity Tracker
 *
 * This module tracks user activity on the client side and reports it to the server
 * to prevent HIPAA-mandated automatic logoff while the user is actively using the app.
 *
 * Features:
 * - Tracks mouse movements, clicks, keyboard, scroll, and touch events
 * - Batches events to reduce network requests
 * - Handles visibility changes (tab switching)
 * - Supports video session mode with heartbeat
 * - Shows warning modal before automatic logoff
 * - Allows user to extend session
 *
 * Usage:
 *   import { ActivityTracker } from './activity-tracker';
 *   const tracker = new ActivityTracker();
 *   tracker.start();
 *
 *   // When entering a video call:
 *   tracker.startVideoSession('video-session-123');
 *
 *   // When leaving a video call:
 *   tracker.endVideoSession();
 *
 *   // On logout:
 *   tracker.stop();
 */

interface ActivityEvent {
  type: string;
  timestamp: number;
  metadata?: Record<string, unknown>;
}

interface ActivityTrackerConfig {
  /** API endpoint for activity reporting */
  activityEndpoint: string;
  /** API endpoint for session verification */
  verifyEndpoint: string;
  /** API endpoint for session extension */
  extendEndpoint: string;
  /** API endpoint for video session start */
  videoStartEndpoint: string;
  /** API endpoint for video session end */
  videoEndEndpoint: string;
  /** API endpoint for video heartbeat */
  videoHeartbeatEndpoint: string;
  /** How often to send activity updates (ms) */
  reportInterval: number;
  /** Debounce time for high-frequency events like mousemove (ms) */
  debounceTime: number;
  /** Callback when session timeout warning is triggered */
  onWarning?: (timeRemaining: number) => void;
  /** Callback when session is terminated */
  onTimeout?: () => void;
  /** Callback when session is extended */
  onExtend?: () => void;
}

const DEFAULT_CONFIG: ActivityTrackerConfig = {
  activityEndpoint: '/api/session/activity',
  verifyEndpoint: '/api/session/verify',
  extendEndpoint: '/api/session/extend',
  videoStartEndpoint: '/api/session/video/start',
  videoEndEndpoint: '/api/session/video/end',
  videoHeartbeatEndpoint: '/api/session/video/heartbeat',
  reportInterval: 30000, // 30 seconds
  debounceTime: 1000, // 1 second
};

export class ActivityTracker {
  private config: ActivityTrackerConfig;
  private events: ActivityEvent[] = [];
  private isRunning = false;
  private reportTimer: ReturnType<typeof setInterval> | null = null;
  private videoHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private lastEventTimes: Map<string, number> = new Map();
  private isInVideoSession = false;
  private videoSessionId: string | null = null;
  private warningActive = false;
  private boundHandlers: Map<string, EventListener> = new Map();

  constructor(config: Partial<ActivityTrackerConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  /**
   * Start tracking user activity
   */
  start(): void {
    if (this.isRunning) return;
    this.isRunning = true;

    this.setupEventListeners();
    this.startReporting();

    console.log('Activity tracker started');
  }

  /**
   * Stop tracking user activity
   */
  stop(): void {
    if (!this.isRunning) return;
    this.isRunning = false;

    this.removeEventListeners();
    this.stopReporting();

    if (this.videoHeartbeatTimer) {
      clearInterval(this.videoHeartbeatTimer);
      this.videoHeartbeatTimer = null;
    }

    this.events = [];
    console.log('Activity tracker stopped');
  }

  /**
   * Start a video session
   * This enables extended timeout and heartbeat mechanism
   */
  async startVideoSession(videoSessionId: string): Promise<void> {
    this.videoSessionId = videoSessionId;
    this.isInVideoSession = true;

    try {
      const response = await fetch(this.config.videoStartEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ videoSessionId }),
      });

      if (!response.ok) {
        throw new Error('Failed to start video session');
      }

      const data = await response.json();

      // Start heartbeat at the interval specified by server
      const heartbeatInterval = data.heartbeatInterval || 60000;
      this.startVideoHeartbeat(heartbeatInterval);

      console.log(`Video session started: ${videoSessionId}`);
    } catch (error) {
      console.error('Failed to start video session:', error);
      this.isInVideoSession = false;
      this.videoSessionId = null;
    }
  }

  /**
   * End the current video session
   */
  async endVideoSession(): Promise<void> {
    if (!this.isInVideoSession) return;

    try {
      await fetch(this.config.videoEndEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
      });

      console.log('Video session ended');
    } catch (error) {
      console.error('Failed to end video session:', error);
    } finally {
      this.isInVideoSession = false;
      this.videoSessionId = null;

      if (this.videoHeartbeatTimer) {
        clearInterval(this.videoHeartbeatTimer);
        this.videoHeartbeatTimer = null;
      }
    }
  }

  /**
   * Extend the session (called when user clicks "Stay logged in")
   */
  async extendSession(): Promise<boolean> {
    try {
      const response = await fetch(this.config.extendEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
      });

      if (!response.ok) {
        return false;
      }

      this.warningActive = false;
      this.config.onExtend?.();
      console.log('Session extended');
      return true;
    } catch (error) {
      console.error('Failed to extend session:', error);
      return false;
    }
  }

  /**
   * Check if currently in a video session
   */
  isVideoSessionActive(): boolean {
    return this.isInVideoSession;
  }

  /**
   * Set up DOM event listeners
   */
  private setupEventListeners(): void {
    const handlers: [string, EventListener, boolean?][] = [
      ['mousemove', this.createDebouncedHandler('mouse_move')],
      ['mousedown', this.createHandler('mouse_click')],
      ['keydown', this.createDebouncedHandler('keyboard')],
      ['scroll', this.createDebouncedHandler('scroll'), true],
      ['touchstart', this.createHandler('touch')],
      ['focus', this.createHandler('focus')],
      ['visibilitychange', this.handleVisibilityChange.bind(this) as EventListener],
    ];

    handlers.forEach(([event, handler, useCapture]) => {
      const target = event === 'visibilitychange' ? document : window;
      target.addEventListener(event, handler, useCapture ?? false);
      this.boundHandlers.set(event, handler);
    });
  }

  /**
   * Remove DOM event listeners
   */
  private removeEventListeners(): void {
    this.boundHandlers.forEach((handler, event) => {
      const target = event === 'visibilitychange' ? document : window;
      target.removeEventListener(event, handler);
    });
    this.boundHandlers.clear();
  }

  /**
   * Create a debounced event handler
   */
  private createDebouncedHandler(eventType: string): EventListener {
    return () => {
      const now = Date.now();
      const lastTime = this.lastEventTimes.get(eventType) || 0;

      if (now - lastTime >= this.config.debounceTime) {
        this.recordEvent(eventType);
        this.lastEventTimes.set(eventType, now);
      }
    };
  }

  /**
   * Create a non-debounced event handler
   */
  private createHandler(eventType: string): EventListener {
    return () => {
      this.recordEvent(eventType);
    };
  }

  /**
   * Handle visibility change (tab switching)
   */
  private handleVisibilityChange(): void {
    if (document.visibilityState === 'visible') {
      this.recordEvent('visibility_change');
      // Immediately verify session when tab becomes visible
      this.verifySession();
    }
  }

  /**
   * Record an activity event
   */
  private recordEvent(type: string): void {
    if (!this.isRunning) return;

    this.events.push({
      type,
      timestamp: Date.now(),
    });

    // Clear warning if user is active
    if (this.warningActive && type !== 'heartbeat') {
      this.warningActive = false;
    }
  }

  /**
   * Start the activity reporting timer
   */
  private startReporting(): void {
    this.reportTimer = setInterval(() => {
      this.reportActivity();
    }, this.config.reportInterval);
  }

  /**
   * Stop the activity reporting timer
   */
  private stopReporting(): void {
    if (this.reportTimer) {
      clearInterval(this.reportTimer);
      this.reportTimer = null;
    }
  }

  /**
   * Start video session heartbeat
   */
  private startVideoHeartbeat(interval: number): void {
    if (this.videoHeartbeatTimer) {
      clearInterval(this.videoHeartbeatTimer);
    }

    this.videoHeartbeatTimer = setInterval(() => {
      this.sendVideoHeartbeat();
    }, interval);
  }

  /**
   * Send video session heartbeat
   */
  private async sendVideoHeartbeat(): Promise<void> {
    if (!this.isInVideoSession) return;

    try {
      const response = await fetch(this.config.videoHeartbeatEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
      });

      if (!response.ok) {
        if (response.status === 401) {
          this.handleSessionTimeout();
        }
        return;
      }

      const data = await response.json();
      this.handleActivityResponse(data);
    } catch (error) {
      console.error('Video heartbeat failed:', error);
    }
  }

  /**
   * Report batched activity to server
   */
  private async reportActivity(): Promise<void> {
    if (this.events.length === 0 && !this.isInVideoSession) {
      // No events to report, but verify session is still valid
      await this.verifySession();
      return;
    }

    try {
      const eventsToSend = [...this.events];
      this.events = [];

      const response = await fetch(this.config.activityEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ events: eventsToSend }),
      });

      if (!response.ok) {
        if (response.status === 401) {
          this.handleSessionTimeout();
        }
        return;
      }

      const data = await response.json();
      this.handleActivityResponse(data);
    } catch (error) {
      console.error('Activity report failed:', error);
    }
  }

  /**
   * Verify session status
   */
  private async verifySession(): Promise<void> {
    try {
      const response = await fetch(this.config.verifyEndpoint, {
        method: 'GET',
        credentials: 'include',
      });

      if (!response.ok) {
        if (response.status === 401) {
          this.handleSessionTimeout();
        }
        return;
      }

      const data = await response.json();
      this.handleActivityResponse(data);
    } catch (error) {
      console.error('Session verification failed:', error);
    }
  }

  /**
   * Handle activity/verify response
   */
  private handleActivityResponse(data: {
    timeUntilLogoff?: number;
    warningActive?: boolean;
  }): void {
    if (data.warningActive && !this.warningActive) {
      this.warningActive = true;
      this.config.onWarning?.(data.timeUntilLogoff || 0);
    }
  }

  /**
   * Handle session timeout
   */
  private handleSessionTimeout(): void {
    this.stop();
    this.config.onTimeout?.();
  }
}

/**
 * Session Warning Modal Component
 *
 * Shows a warning when session is about to timeout.
 * Allows user to extend their session or log out.
 */
export class SessionWarningModal {
  private container: HTMLElement | null = null;
  private countdownTimer: ReturnType<typeof setInterval> | null = null;
  private timeRemaining = 0;
  private onExtend: () => Promise<boolean>;
  private onLogout: () => void;

  constructor(
    onExtend: () => Promise<boolean>,
    onLogout: () => void
  ) {
    this.onExtend = onExtend;
    this.onLogout = onLogout;
  }

  /**
   * Show the warning modal
   */
  show(timeRemaining: number): void {
    if (this.container) {
      this.hide();
    }

    this.timeRemaining = Math.ceil(timeRemaining / 1000);
    this.createModal();
    this.startCountdown();
  }

  /**
   * Hide the warning modal
   */
  hide(): void {
    if (this.countdownTimer) {
      clearInterval(this.countdownTimer);
      this.countdownTimer = null;
    }

    if (this.container) {
      this.container.remove();
      this.container = null;
    }
  }

  /**
   * Create the modal DOM elements
   */
  private createModal(): void {
    this.container = document.createElement('div');
    this.container.id = 'session-warning-modal';
    this.container.innerHTML = `
      <div class="session-warning-overlay">
        <div class="session-warning-content">
          <h2>Session Timeout Warning</h2>
          <p>Your session will expire due to inactivity in:</p>
          <div class="session-warning-countdown" id="session-countdown">
            ${this.formatTime(this.timeRemaining)}
          </div>
          <p>Click "Stay Logged In" to continue your session.</p>
          <div class="session-warning-buttons">
            <button class="session-warning-extend" id="extend-session-btn">
              Stay Logged In
            </button>
            <button class="session-warning-logout" id="logout-session-btn">
              Log Out
            </button>
          </div>
        </div>
      </div>
      <style>
        .session-warning-overlay {
          position: fixed;
          top: 0;
          left: 0;
          right: 0;
          bottom: 0;
          background: rgba(0, 0, 0, 0.7);
          display: flex;
          align-items: center;
          justify-content: center;
          z-index: 999999;
        }
        .session-warning-content {
          background: white;
          padding: 32px;
          border-radius: 8px;
          text-align: center;
          max-width: 400px;
          box-shadow: 0 4px 20px rgba(0, 0, 0, 0.3);
        }
        .session-warning-content h2 {
          margin: 0 0 16px 0;
          color: #d32f2f;
        }
        .session-warning-countdown {
          font-size: 48px;
          font-weight: bold;
          color: #d32f2f;
          margin: 24px 0;
        }
        .session-warning-buttons {
          display: flex;
          gap: 16px;
          justify-content: center;
          margin-top: 24px;
        }
        .session-warning-extend {
          background: #1976d2;
          color: white;
          border: none;
          padding: 12px 24px;
          border-radius: 4px;
          font-size: 16px;
          cursor: pointer;
        }
        .session-warning-extend:hover {
          background: #1565c0;
        }
        .session-warning-logout {
          background: #757575;
          color: white;
          border: none;
          padding: 12px 24px;
          border-radius: 4px;
          font-size: 16px;
          cursor: pointer;
        }
        .session-warning-logout:hover {
          background: #616161;
        }
      </style>
    `;

    document.body.appendChild(this.container);

    // Add event listeners
    const extendBtn = document.getElementById('extend-session-btn');
    const logoutBtn = document.getElementById('logout-session-btn');

    extendBtn?.addEventListener('click', async () => {
      const extended = await this.onExtend();
      if (extended) {
        this.hide();
      }
    });

    logoutBtn?.addEventListener('click', () => {
      this.hide();
      this.onLogout();
    });
  }

  /**
   * Start the countdown timer
   */
  private startCountdown(): void {
    this.countdownTimer = setInterval(() => {
      this.timeRemaining--;

      const countdownEl = document.getElementById('session-countdown');
      if (countdownEl) {
        countdownEl.textContent = this.formatTime(this.timeRemaining);
      }

      if (this.timeRemaining <= 0) {
        this.hide();
        this.onLogout();
      }
    }, 1000);
  }

  /**
   * Format time as MM:SS
   */
  private formatTime(seconds: number): string {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  }
}

/**
 * Initialize the activity tracker with session warning modal
 */
export function initializeActivityTracker(
  config: Partial<ActivityTrackerConfig> = {},
  onLogout: () => void
): ActivityTracker {
  const warningModal = new SessionWarningModal(
    async () => tracker.extendSession(),
    onLogout
  );

  const tracker = new ActivityTracker({
    ...config,
    onWarning: (timeRemaining) => {
      warningModal.show(timeRemaining);
    },
    onTimeout: onLogout,
    onExtend: () => {
      warningModal.hide();
    },
  });

  return tracker;
}

export default ActivityTracker;
