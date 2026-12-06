import { verifyJwtMiddleware } from './authMiddleware';

// Backward-compatible alias.
// Authentication must use the central security middleware.
export const attachUserFromJWT = verifyJwtMiddleware;