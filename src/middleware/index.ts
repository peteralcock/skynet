/**
 * Middleware exports for Firebase Auth Sessions
 */

export {
  requireAuth,
  optionalAuth,
  requireClaim,
  requireHIPAAAccess,
  AuthenticatedRequest,
} from './auth.middleware';
