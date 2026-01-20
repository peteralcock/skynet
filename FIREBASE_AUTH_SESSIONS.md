# Firebase Auth Sessions with HIPAA-Compliant Automatic Logoff

This implementation provides secure Firebase authentication session management with activity tracking for HIPAA § 164.312(a)(2)(iii) compliance (Automatic Logoff).

## Overview

### Problem Statement

The previous implementation had several issues:
1. Only verified Firebase token at login, then used a custom insecure JWT
2. Used express-session's MemoryStore (not production-ready)
3. No activity tracking for HIPAA automatic logoff
4. Custom token could be reverse-engineered

### Solution

This implementation:
1. Uses Firebase's built-in session cookies (cryptographically secure)
2. Verifies sessions on EVERY request through middleware
3. Uses Redis for activity state storage (production-ready)
4. Tracks user activity for HIPAA-compliant automatic logoff
5. Supports video sessions with extended timeout

## Architecture

```
┌─────────────────┐     ┌─────────────────┐     ┌─────────────────┐
│   Client App    │────▶│  Express Server │────▶│    Firebase     │
│                 │     │                 │     │  Admin SDK      │
│ ActivityTracker │     │ - Auth Middleware│    │                 │
│ SessionWarning  │     │ - Session Routes│     │ Session Cookies │
└─────────────────┘     └────────┬────────┘     └─────────────────┘
                                 │
                                 ▼
                        ┌─────────────────┐
                        │     Redis       │
                        │                 │
                        │ Activity State  │
                        │ Session Info    │
                        └─────────────────┘
```

## Key Components

### 1. Firebase Session Service (`firebase-session.service.ts`)

Handles secure session cookie creation and verification:
- Creates Firebase session cookies from ID tokens
- Verifies session cookies on every request
- Supports token revocation
- Checks token age to prevent replay attacks

### 2. Session Store (`session-store.service.ts`)

Redis-based storage for session activity state:
- Replaces express-session's MemoryStore
- Stores activity timestamps and video session state
- Supports horizontal scaling across multiple servers
- Includes TTL for automatic cleanup

### 3. Activity Tracker Service (`activity-tracker.service.ts`)

Server-side activity tracking:
- Records user activity events
- Checks inactivity timeout
- Issues warnings before logoff
- Handles video session extended timeout

### 4. Auth Middleware (`auth.middleware.ts`)

Request authentication:
- Verifies Firebase session cookie on EVERY request
- Checks activity timeout for HIPAA compliance
- Attaches session info to request
- Sets warning headers when needed

### 5. Client Activity Tracker (`client/activity-tracker.ts`)

Browser-side activity tracking:
- Captures mouse, keyboard, scroll, touch events
- Batches events for efficient reporting
- Handles visibility changes (tab switching)
- Manages video session heartbeats
- Shows warning modal before logoff

## HIPAA Compliance

### § 164.312(a)(2)(iii) - Automatic Logoff

This implementation meets the HIPAA automatic logoff requirement:

| Feature | Implementation |
|---------|---------------|
| Inactivity detection | Mouse, keyboard, scroll, touch, visibility tracking |
| Timeout period | Configurable (default 15 minutes, recommended 5-15) |
| Warning before logoff | 2-minute warning with "Stay logged in" option |
| Video session handling | Extended timeout (30 min) with heartbeat mechanism |
| Audit logging | All session events logged for compliance |

### Recommended Timeout Settings

Per HIPAA guidance:
- **Shared/accessible areas**: 5-10 minutes
- **Restricted areas**: Up to 15 minutes
- **Mobile devices**: Shorter timeouts recommended
- **Video sessions**: Extended timeout with heartbeat

## API Endpoints

### Session Management

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/session/login` | POST | Create session from Firebase ID token |
| `/api/session/logout` | POST | Terminate current session |
| `/api/session/verify` | GET | Verify session and get status |
| `/api/session/activity` | POST | Report user activity |
| `/api/session/extend` | POST | Extend session (reset timeout) |

### Video Session

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/session/video/start` | POST | Start video session (extended timeout) |
| `/api/session/video/end` | POST | End video session |
| `/api/session/video/heartbeat` | POST | Video session keepalive |

## Usage Example

### Server Setup

```typescript
import express from 'express';
import cookieParser from 'cookie-parser';
import sessionRoutes from './routes/session.routes';
import { requireAuth } from './middleware/auth.middleware';

const app = express();
app.use(express.json());
app.use(cookieParser());

// Session routes
app.use('/api/session', sessionRoutes);

// Protected routes
app.get('/api/protected', requireAuth, (req, res) => {
  res.json({ user: req.session?.userId });
});
```

### Client Integration

```typescript
import { initializeActivityTracker } from './client/activity-tracker';

// Initialize after login
const tracker = initializeActivityTracker({
  reportInterval: 30000, // 30 seconds
}, () => {
  // Called on timeout - redirect to login
  window.location.href = '/login';
});

tracker.start();

// When entering a video call
tracker.startVideoSession('video-123');

// When leaving a video call
tracker.endVideoSession();

// On logout
tracker.stop();
```

## Configuration

See `.env.example` for all configuration options:

```env
# HIPAA timeouts
HIPAA_STANDARD_TIMEOUT=900000   # 15 minutes
HIPAA_VIDEO_TIMEOUT=1800000     # 30 minutes
HIPAA_WARNING_PERIOD=120000     # 2 minutes

# Firebase
FIREBASE_PROJECT_ID=your-project-id
FIREBASE_SERVICE_ACCOUNT_PATH=/path/to/key.json

# Redis
REDIS_HOST=localhost
REDIS_PORT=6379
```

## Security Considerations

1. **Session Cookies**: Firebase session cookies are:
   - HTTP-only (not accessible via JavaScript)
   - Secure (HTTPS only in production)
   - SameSite=Strict (CSRF protection)

2. **Token Verification**: Every request verifies:
   - Session cookie is valid
   - Token hasn't been revoked
   - Activity timeout hasn't expired

3. **Session Revocation**: Sessions can be revoked:
   - On password change
   - On admin action
   - On security incident

4. **Rate Limiting**: Auth endpoints are rate-limited:
   - 100 requests/15min for general auth
   - 10 requests/15min for login

## Migration from Previous Implementation

1. Deploy new services alongside existing
2. Update login flow to use new session creation
3. Add activity tracker to frontend
4. Update middleware to use new verification
5. Monitor and adjust timeout settings

## References

- [Firebase Session Cookies](https://firebase.google.com/docs/auth/admin/manage-cookies)
- [HIPAA § 164.312(a)(2)(iii)](https://www.law.cornell.edu/cfr/text/45/164.312)
- [HIPAA Automatic Logoff Guide](https://www.complydome.com/compliance-resources/is-automatic-logoff-required-by-hipaa-a-guide-to-the-addressable-safeguard-45-cfr-164312a1iii)
