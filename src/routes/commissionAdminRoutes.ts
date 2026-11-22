import { Router, Request, Response } from 'express';
import { verifyJwtMiddleware } from '../middlewares/authMiddleware';
import { authorizeRoles } from '../middlewares/roleMiddleware';
import { CommissionAdminService } from '../services/CommissionAdminService';

import { MerchantCommissionAdminService } from '../services/MerchantCommissionAdminService';

const router = Router();

router.use(verifyJwtMiddleware);
router.use(authorizeRoles(['admin']));

router.get('/settings', async (_req: Request, res: Response) => {
    try {
        const adminId = Number(((_req as Request & {
            user?: { id: number }
        }).user)?.id);
        await MerchantCommissionAdminService.requireAdmin(adminId);
        const settings = await CommissionAdminService.getSettings();
        return res.json(settings);
    } catch (error) {
        if (error instanceof Error && error.message === 'FORBIDDEN') return res.status(403).json({ message: 'Forbidden' });
        console.error('Commission settings read failed:', error);
        return res.status(500).json({
            message: 'Unable to load commission settings'
        });
    }
});

router.put('/settings', async (req: Request, res: Response) => {
    const enabled = req.body?.enabled;
    const reason = req.body?.reason;
    const defaultRateBps = req.body?.defaultRateBps;
    const expectedVersion = req.body?.expectedVersion;

    if (
        typeof enabled !== 'boolean' ||
        !Number.isSafeInteger(defaultRateBps) ||
        defaultRateBps < 1 || defaultRateBps >= 10000 ||
        !/^[1-9]\d*$/.test(String(expectedVersion)) ||
        typeof reason !== 'string' ||
        reason.trim().length < 10 ||
        reason.trim().length > 500
    ) {
        return res.status(400).json({
            message: 'Valid enabled, defaultRateBps (1-9999), expectedVersion and reason (10-500 chars) required'
        });
    }

    try {
        const adminId = Number((req as Request & { user?: { id: number } }).user?.id);

        const settings = await CommissionAdminService.setGlobalEnabled(
            adminId,
            enabled,
            defaultRateBps,
            expectedVersion,
            reason
        );

        return res.json({
            message: 'Commission settings saved',
            settings
        });
    } catch (error) {
        if (error instanceof Error && error.message === 'FORBIDDEN') return res.status(403).json({ message: 'Forbidden' });
        if (error instanceof Error && error.message === 'POLICY_VERSION_CONFLICT') return res.status(409).json({ message: 'Settings changed. Refresh and try again.' });
        if (error instanceof Error && error.message.startsWith('INVALID_')) return res.status(400).json({ message: error.message });
        console.error('Commission settings update failed:', error);
        return res.status(500).json({
            message: 'Unable to update commission settings'
        });
    }
});

function respondError(res: Response, error: unknown) {
    const code = error instanceof Error ? error.message : '';

    if (code === 'FORBIDDEN') {
        return res.status(403).json({ message: 'Forbidden' });
    }

    if (code === 'POLICY_VERSION_CONFLICT') {
        return res.status(409).json({
            message: 'Commission policy changed. Refresh before saving.'
        });
    }

    if (code === 'MERCHANT_NOT_FOUND') {
        return res.status(404).json({ message: 'Merchant not found' });
    }

    if (code.startsWith('INVALID_')) {
        return res.status(400).json({ message: code });
    }

    console.error('Commission administration failed:', error);
    return res.status(500).json({
        message: 'Commission administration request failed'
    });
}

router.get('/merchant-policy/:id', async (req: Request, res: Response) => {
    try {
        const adminId = Number((req as Request & {
            user?: { id: number }
        }).user?.id);

        const policy = await MerchantCommissionAdminService.getPolicy(
            adminId,
            Number(req.params.id)
        );

        return res.json(policy);
    } catch (error) {
        return respondError(res, error);
    }
});

router.put('/merchant-policy/:id', async (req: Request, res: Response) => {
    try {
        const adminId = Number((req as Request & {
            user?: { id: number }
        }).user?.id);

        const mode = req.body?.mode;
        const rateBps = req.body?.rateBps ?? null;
        const reason = req.body?.reason;
        const expectedVersion = req.body?.expectedVersion;

        if (
            expectedVersion === undefined ||
            (expectedVersion !== null &&
                !(
                    (typeof expectedVersion === 'string' &&
                     /^[1-9]\d*$/.test(expectedVersion)) ||
                    (typeof expectedVersion === 'number' &&
                     Number.isSafeInteger(expectedVersion) &&
                     expectedVersion > 0)
                ))
        ) {
            return res.status(400).json({
                message: 'Valid expectedVersion is required'
            });
        }

        const policy = await MerchantCommissionAdminService.setPolicy(
            adminId,
            Number(req.params.id),
            mode,
            rateBps,
            reason,
            expectedVersion
        );

        return res.json({
            message: 'Merchant commission policy saved',
            policy
        });
    } catch (error) {
        return respondError(res, error);
    }
});

router.get('/audit', async (req: Request, res: Response) => {
    try {
        const adminId = Number((req as Request & {
            user?: { id: number }
        }).user?.id);

        const rawLimit = req.query.limit;
        const limit = rawLimit === undefined ? 50 : Number(rawLimit);

        const events = await MerchantCommissionAdminService.getAudit(
            adminId,
            limit
        );

        return res.json(events);
    } catch (error) {
        return respondError(res, error);
    }
});
export default router;
