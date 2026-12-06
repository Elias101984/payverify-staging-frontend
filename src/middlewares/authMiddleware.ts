import {
    Request,
    Response,
    NextFunction,
} from 'express';

import { IncomingHttpHeaders } from 'http';
import jwt from 'jsonwebtoken';
import { User } from '../models/User';
import SecureSessionService from '../services/SecureSessionService';

export interface AuthenticatedRequest extends Request {
    user?: any;
    headers: IncomingHttpHeaders;
}

export const verifyJwtMiddleware = async (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
): Promise<void> => {

    const rejectSession = (): void => {
        res.status(401).json({
            message: 'Invalid or expired session. Please log in again.'
        });
    };

    const authHeader = req.headers.authorization;

    if (
        typeof authHeader !== 'string' ||
        authHeader.length > 8192
    ) {
        rejectSession();
        return;
    }

    const match = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(
        authHeader
    );

    if (!match) {
        rejectSession();
        return;
    }

    const secret = process.env.JWT_SECRET;

    if (!secret) {
        console.error('Authentication configuration unavailable');

        res.status(503).json({
            message: 'Authentication temporarily unavailable'
        });

        return;
    }

    let decoded: jwt.JwtPayload;

    try {
        const payload = jwt.verify(match[1], secret, {
            algorithms: ['HS256']
        });

        if (
            typeof payload !== 'object' ||
            payload === null ||
            !Number.isSafeInteger(payload.id) ||
            payload.id <= 0 ||
            !Number.isSafeInteger(payload.authVersion) ||
            payload.authVersion < 0 ||
            typeof payload.sid !== 'string' ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(payload.sid) ||
            typeof payload.exp !== 'number' ||
            !Number.isFinite(payload.exp) ||
            typeof payload.role !== 'string' ||
            typeof payload.email !== 'string'
        ) {
            rejectSession();
            return;
        }

        decoded = payload;

    } catch {
        rejectSession();
        return;
    }

    try {

        const currentUser = await User.findByPk(decoded.id);

        if (
            !currentUser ||
            decoded.authVersion !== (currentUser.auth_version || 0) ||
            decoded.role !== currentUser.role ||
            decoded.email !== currentUser.email ||
            (
                currentUser.role === 'merchant' &&
                !currentUser.email_verified_at
            )
        ) {
            rejectSession();
            return;
        }

        const activeSession = await SecureSessionService.isActive(
            decoded.sid,
            currentUser.id,
            decoded.authVersion
        );

        if (!activeSession) {
            rejectSession();
            return;
        }

        req.user = {
            ...decoded,
            id: currentUser.id,
            email: currentUser.email,
            role: currentUser.role
        };

    } catch {
        console.error('Authentication database verification failed');

        res.status(503).json({
            message: 'Authentication temporarily unavailable'
        });

        return;
    }

    next();
};

export const authenticate = verifyJwtMiddleware;

export default verifyJwtMiddleware;