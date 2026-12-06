import { QueryTypes } from 'sequelize';
import { sequelize } from '../config/db';
// src/routes/meRoutes.ts
import { Router, Request, Response } from 'express';
import { Op } from 'sequelize';
import { Merchant } from '../models/Merchant';
import verifyJwtMiddleware from '../middlewares/authMiddleware'; // ✅ your middleware
import { MerchantOnboardingPolicy, validateMerchantEligibility } from '../services/MerchantOnboardingPolicy';

import { getCurrentLegalDocuments } from '../services/LegalAcknowledgmentService';

import { ApplicationRequirementError, getMerchantApplication, submitMerchantApplication } from '../services/MerchantApplicationService';
import { LegalRequirementError } from '../services/LegalAcknowledgmentService';
import { suspensionForUser } from '../services/MerchantLifecycleService';

const router = Router();
// PAYVERIFY_LEGAL_ACKNOWLEDGMENT_V1
const legalAckType = (type: string) => type === 'terms_of_service' ? 'terms_acceptance' : 'privacy_acknowledgment';
router.get('/me/onboarding/legal', verifyJwtMiddleware, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const userId = Number(req.user?.id);
    if (!Number.isSafeInteger(userId) || userId <= 0) return res.sendStatus(401);
    if (req.user?.role !== 'merchant') return res.sendStatus(403);
    try {
        const documents = await getCurrentLegalDocuments();
        const acks = await sequelize.query<{ legal_document_id: string; acknowledgment_type: string }>(
            'SELECT legal_document_id::text, acknowledgment_type FROM public.user_legal_acknowledgments WHERE user_id = :userId',
            { type: QueryTypes.SELECT, replacements: { userId } });
        const result = documents.map(doc => ({ ...doc, acknowledgmentType: legalAckType(doc.document_type),
            acknowledged: acks.some(a => a.legal_document_id === doc.id && a.acknowledgment_type === legalAckType(doc.document_type)) }));
        return res.json({ available: result.length === 2, complete: result.length === 2 && result.every(d => d.acknowledged), documents: result });
    } catch { return res.status(503).json({ message: 'Legal documents are temporarily unavailable.' }); }
});
router.post('/me/onboarding/legal/acknowledge', verifyJwtMiddleware, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const userId = Number(req.user?.id);
    if (!Number.isSafeInteger(userId) || userId <= 0) return res.sendStatus(401);
    if (req.user?.role !== 'merchant') return res.sendStatus(403);
    const { acknowledgments } = req.body ?? {};
    if (!Array.isArray(acknowledgments) || acknowledgments.length !== 2 || acknowledgments.some(a => !a || typeof a.documentId !== 'string' || !/^[1-9]\d{0,18}$/.test(a.documentId) || typeof a.contentHash !== 'string' || !/^[a-f0-9]{64}$/.test(a.contentHash) || a.accepted !== true) || new Set(acknowledgments.map(a => a.documentId)).size !== 2) {
        return res.status(400).json({ message: 'Explicit acknowledgment of both documents is required.' });
    }
    try {
        const outcome = await sequelize.transaction(async transaction => {
            await sequelize.query('LOCK TABLE public.legal_documents IN SHARE MODE', { transaction });
            const documents = await getCurrentLegalDocuments(transaction);
            if (documents.length !== 2) return 'unavailable';
            if (!documents.every(d => acknowledgments.some(a => a.documentId === d.id && a.contentHash === d.content_hash))) return 'outdated';
            for (const doc of documents) {
                await sequelize.query(`INSERT INTO public.user_legal_acknowledgments (user_id, legal_document_id, acknowledgment_type)
                    VALUES (:userId, :documentId, :acknowledgmentType)
                    ON CONFLICT (user_id, legal_document_id, acknowledgment_type) DO NOTHING`,
                    { transaction, replacements: { userId, documentId: doc.id, acknowledgmentType: legalAckType(doc.document_type) } });
            }
            return 'complete';
        });
        if (outcome === 'unavailable') return res.status(503).json({ message: 'Required legal documents are unavailable.' });
        if (outcome === 'outdated') return res.status(409).json({ code: 'LEGAL_VERSION_CHANGED', message: 'Please reload and review the current agreements.' });
        return res.json({ complete: true, message: 'Legal acknowledgments recorded successfully.' });
    } catch { return res.status(503).json({ message: 'Unable to record legal acknowledgments.' }); }
});

/**
 * Parse positive integer with fallback.
 */
function parsePositiveInt(val: unknown, fallback: number): number {
    const n = Number(val);
    return Number.isInteger(n) && n > 0 ? n : fallback;
}

/**
 * GET /me/merchants
 * Returns merchants owned by the authenticated app user.
 *
 * Query params (optional):
 *  - limit: number (default 20)
 *  - offset: number (default 0)
 *  - q: string (search in merchant name, case-insensitive)
 *
 * Auth:
 *  - Requires bearer JWT; verifyJwtMiddleware must attach req.user.id
 */
router.get(
    '/me/merchants',
    verifyJwtMiddleware,
    async (req: Request, res: Response) => {
        try {
            const userId = req.user?.id as number | undefined;
            if (!userId) {
                return res.status(401).json({ message: 'Unauthorized' });
            }

            const limit = parsePositiveInt(req.query.limit, 20);
            const offset = Math.max(0, Number(req.query.offset) || 0);
            const q = (req.query.q as string | undefined)?.trim();

            const where: any = { userId };
            if (q && q.length > 0) {
                where.name = { [Op.iLike]: `%${q}%` };
            }

            const { rows, count } = await Merchant.findAndCountAll({
                where,
                attributes: ['id', 'name'],
                order: [['name', 'ASC']],
                limit,
                offset,
            });

            return res.json({ rows, count, limit, offset });
        } catch (err) {
            console.error('GET /me/merchants error:', err);
            return res.status(500).json({ message: 'Failed to load merchants' });
        }
    }
);

router.get('/me/account-status', verifyJwtMiddleware, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control','no-store');
    if(req.user?.role!=='merchant') return res.sendStatus(403);
    try { return res.json({suspension:await suspensionForUser(req.user.id),supportEmail:process.env.PAYVERIFY_SUPPORT_EMAIL || null}); }
    catch { return res.status(503).json({message:'Merchant account status is unavailable.'}); }
});
router.get('/me/onboarding', verifyJwtMiddleware, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.user?.role !== 'merchant') return res.status(403).json({ message: 'Merchant access required.' });
    try {
        const merchants = await Merchant.findAll({ where: { userId: req.user.id }, attributes: ['id', 'name', 'status', 'phone', 'cac_number', 'representative_name', 'paystack_subaccount_code', 'paystack_subaccount_id'] });
        return res.json({ suspended:merchants.some(m=>m.status==='suspended'), operationalAccess: merchants.length > 0 && merchants.every(m => m.status === 'approved' && Boolean(m.paystack_subaccount_code)), merchants: merchants.map(m => ({ id: m.id, name: m.name, status: m.status, phone: m.get('phone'), representative: m.get('representative_name'), cacNumber: m.get('cac_number'), settlementConfigured: /^ACCT_[A-Za-z0-9]{1,95}$/.test(m.paystack_subaccount_code || '') && Number(m.paystack_subaccount_id) > 0 })) });
    } catch { return res.status(503).json({ message: 'Unable to confirm onboarding status.' }); }
});

router.get('/me/onboarding/application', verifyJwtMiddleware, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.user?.role !== 'merchant') return res.sendStatus(403);
    try {
        return res.json(await getMerchantApplication(req.user.id));
    } catch {
        return res.status(503).json({ message: 'Application status is unavailable.' });
    }
});

router.post('/me/onboarding/application', verifyJwtMiddleware, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.user?.role !== 'merchant') return res.sendStatus(403);
    const response = req.body?.reviewResponse;
    if (response !== undefined && (typeof response !== 'string' || response.trim().length < 10 || response.trim().length > 1000)) {
        return res.status(400).json({ message: 'Provide a response between 10 and 1000 characters.' });
    }
    try {
        return res.json(await submitMerchantApplication(req.user.id, response?.trim()));
    } catch (error) {
        if (error instanceof LegalRequirementError) return res.status(error.status).json({ code: error.code, message: error.message });
        if (error instanceof ApplicationRequirementError) return res.status(409).json({ message: error.message });
        return res.status(503).json({ message: 'Unable to submit the application. Check the status before retrying.' });
    }
});

router.get('/me/onboarding/eligibility', verifyJwtMiddleware, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.user?.role !== 'merchant') return res.sendStatus(403);
    const { minimumAge, eligibilityVersion } = MerchantOnboardingPolicy;
    try {
        const [state] = await sequelize.query<{ complete: boolean }>(
            `SELECT COUNT(*) = 1 AND COALESCE(BOOL_AND(EXISTS (
                 SELECT 1 FROM public.merchant_eligibility_attestations e
                 WHERE e.merchant_id = m.id AND e.user_id = :userId AND e.policy_version = :eligibilityVersion
                   AND e.minimum_age = :minimumAge AND e.age_confirmed AND e.authorized_representative_confirmed
             )), false) AS complete
             FROM public.merchants m WHERE m."userId" = :userId`, {
                type: QueryTypes.SELECT, replacements: { userId: req.user.id, minimumAge, eligibilityVersion }
            }
        );
        return res.json({ minimumAge, eligibilityVersion, complete: state?.complete === true });
    } catch {
        return res.status(503).json({ message: 'Eligibility status is unavailable.' });
    }
});

router.post('/me/onboarding/eligibility', verifyJwtMiddleware, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.user?.role !== 'merchant') return res.sendStatus(403);
    const validationError = validateMerchantEligibility(req.body);
    if (validationError) return res.status(400).json({ message: validationError });
    const { eligibilityVersion, minimumAge } = MerchantOnboardingPolicy;
    const userId = req.user.id;
    try {
        const recorded = await sequelize.transaction(async transaction => {
            const rows = await sequelize.query<{ id: number; status: string }>(
                `SELECT m.id, m.status FROM public.merchants m JOIN public.users u ON u.id = m."userId"
                 WHERE m."userId" = :userId AND u.role = 'merchant' AND u.email_verified_at IS NOT NULL
                 FOR UPDATE OF m,u`, { type: QueryTypes.SELECT, transaction, replacements: { userId } }
            );
            if (rows.length !== 1 || !['pending', 'approved', 'suspended'].includes(rows[0].status)) return false;
            await sequelize.query(
                `INSERT INTO public.merchant_eligibility_attestations
                    (merchant_id, user_id, policy_version, minimum_age, age_confirmed, authorized_representative_confirmed)
                 VALUES (:merchantId, :userId, :eligibilityVersion, :minimumAge, true, true)
                 ON CONFLICT (merchant_id, user_id, policy_version) DO NOTHING`,
                { transaction, replacements: { merchantId: rows[0].id, userId, eligibilityVersion, minimumAge } }
            );
            return true;
        });
        if (!recorded) return res.status(409).json({ message: 'A unique eligible merchant and verified email are required.' });
        return res.json({ complete: true, eligibilityVersion, minimumAge });
    } catch {
        return res.status(503).json({ message: 'Unable to record eligibility.' });
    }
});

// PAYVERIFY_ONBOARDING_BUSINESS_V1
router.put(
    '/me/onboarding/business',
    verifyJwtMiddleware,
    async (req: Request, res: Response) => {
        res.setHeader('Cache-Control', 'no-store');

        if (req.user?.role !== 'merchant') {
            return res.status(403).json({
                message: 'Merchant access required.'
            });
        }

        const {
            phone,
            representativeName,
            cacNumber
        } = req.body ?? {};

        if (
            typeof phone !== 'string' ||
            !/^\+[1-9]\d{7,14}$/.test(phone.trim()) ||
            typeof representativeName !== 'string' ||
            representativeName.trim().length < 2 ||
            representativeName.trim().length > 200 ||
            (
                cacNumber != null &&
                (
                    typeof cacNumber !== 'string' ||
                    cacNumber.trim().length > 50
                )
            )
        ) {
            return res.status(400).json({
                message: 'Invalid business profile details.'
            });
        }

        try {
            const merchants = await Merchant.findAll({
                where: { userId: req.user.id },
                limit: 2
            });

            if (merchants.length !== 1) {
                return res.status(409).json({
                    message: 'A unique merchant profile is required.'
                });
            }

            const merchant = merchants[0];

            const [updated] = await Merchant.update(
                {
                    phone: phone.trim(),
                    representative_name:
                        representativeName.trim(),
                    cac_number: cacNumber?.trim() || null
                },
                {
                    where: {
                        id: merchant.id,
                        userId: req.user.id,
                        status: 'pending'
                    }
                }
            );

            if (updated !== 1) {
                return res.status(409).json({
                    message:
                        'Business profile cannot currently be edited.'
                });
            }

            return res.json({
                success: true,
                message: 'Business profile saved.'
            });

        } catch {
            return res.status(500).json({
                message: 'Unable to save business profile.'
            });
        }
    }
);

export default router;

/**
 * @openapi
 * /me/merchants:
 *   get:
 *     tags: [Me]
 *     summary: List my merchants
 *     description: Returns merchants owned by the authenticated user.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, default: 20 }
 *       - in: query
 *         name: offset
 *         schema: { type: integer, minimum: 0, default: 0 }
 *       - in: query
 *         name: q
 *         schema: { type: string }
 *         description: Case-insensitive search in businessName
 *     responses:
 *       200:
 *         description: Merchant list
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 rows:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       id: { type: integer }
 *                       businessName: { type: string }
 *                 count: { type: integer }
 *                 limit: { type: integer }
 *                 offset: { type: integer }
 *       401:
 *         description: Unauthorized
 *       500:
 *         description: Server error
 */
