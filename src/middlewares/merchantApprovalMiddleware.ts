import { Request, Response, NextFunction } from 'express';
import Merchant from '../models/Merchant';

/**
 * Operational access requires an approved merchant.
 * Authentication must run before this middleware.
 * Onboarding and reconciliation must remain separate.
 */
export async function requireApprovedMerchant(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    const user = (req as Request & {
        user?: { id: number; role: string };
    }).user;

    if (!user || !user.id) {
        res.status(401).json({
            code: 'AUTHENTICATION_REQUIRED',
            message: 'Authentication is required.'
        });
        return;
    }

    // Existing admin authorization remains in downstream handlers.
    if (user.role === 'admin') {
        next();
        return;
    }

    if (user.role !== 'merchant') {
        res.status(403).json({
            code: 'MERCHANT_ACCESS_REQUIRED',
            message: 'Merchant access is required.'
        });
        return;
    }

    try {
        const merchants = await Merchant.findAll({
            where: { userId: user.id },
            attributes: ['id', 'status', 'paystack_subaccount_code']
        });

        if (merchants.some(m=>m.status==='suspended')) {
            res.status(403).json({code:'MERCHANT_SUSPENDED',message:'Your merchant account is temporarily suspended.'});
            return;
        }
        // Fail closed for missing or mixed approval states.
        // Target-specific authorization remains downstream.
        if (
            merchants.length === 0 ||
            merchants.some(m => m.status !== 'approved' || !m.paystack_subaccount_code)
        ) {
            res.status(403).json({
                code: 'MERCHANT_APPROVAL_REQUIRED',
                message:
                    'Your merchant account requires administrator approval before business operations are available.'
            });
            return;
        }

        next();
    } catch {
        res.status(503).json({
            code: 'MERCHANT_ACCESS_UNAVAILABLE',
            message: 'Merchant access could not be confirmed. Please try again.'
        });
    }
}
