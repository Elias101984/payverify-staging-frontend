import { Request, Response } from 'express';

// Legacy registration retired.
// Merchant registration must use the hardened auth flow.
export const registerUser = (_req: Request, res: Response) => {
    return res.status(410).json({
        code: 'LEGACY_REGISTRATION_DISABLED',
        message: 'Please use the merchant registration page.'
    });
};