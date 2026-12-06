import express, { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { isBusinessAccountMatch, isTemporaryBankResolutionFailure, resolvePaystackBankAccount, settlementPaystackKey } from '../services/PaystackBankAccountService';
import rateLimit from 'express-rate-limit';
import { randomUUID, createHash } from 'crypto';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../config/db';
import { Merchant } from '../models/Merchant';
import { verifyJwtMiddleware } from '../middlewares/authMiddleware';
import { authorizeRoles } from '../middlewares/roleMiddleware';
import { DocumentSecurityError, DocumentSecurityService } from '../services/DocumentSecurityService';
import { DocumentEncryptionService } from '../services/DocumentEncryptionService';

import { assertCurrentLegalAcknowledgments, LegalRequirementError } from '../services/LegalAcknowledgmentService';

import {
    activateSettlementLive, cancelLiveReservation, liveActivationEnabled,
    liveOwnershipEnabled, reconcileLiveActivation, verifyTestSettlementSubaccount
} from '../services/SettlementActivationService';

import { legacyReconciliationEnabled, reconcileLegacyMerchant } from '../services/LegacyMerchantReconciliationService';

import { ApplicationRequirementError, reviewLinkedApplication } from '../services/MerchantApplicationService';
import { MerchantOnboardingPolicy } from '../services/MerchantOnboardingPolicy';
import { operationalStatus } from '../services/MerchantLifecycleService';

const router = express.Router();
const workflowMode = () => process.env.NODE_ENV === 'production' ? 'live' : 'test';

async function requireCurrentLegal(req: Request, res: Response, next: NextFunction) {
    try {
        await assertCurrentLegalAcknowledgments(actor(req));
        next();
    } catch (error) {
        if (error instanceof LegalRequirementError) {
            return res.status(error.status).json({ code: error.code, message: error.message });
        }
        return res.status(503).json({ code: 'LEGAL_DOCUMENTS_UNAVAILABLE', message: 'Unable to confirm legal acknowledgments.' });
    }
}

const merchantOnly = authorizeRoles(['merchant']);
const adminOnly = authorizeRoles(['admin']);

let activeUploads = 0;

function actor(req: Request): number {
    const user = (req as any).user;
    const id = Number(user?.id ?? user?.userId);
    if (!Number.isSafeInteger(id) || id <= 0) {
        throw new Error('Invalid session');
    }
    return id;
}

function encryption() {
    return new DocumentEncryptionService(
        workflowMode() === 'live' ? 'live-v1' : 'local-v1',
        (workflowMode() === 'live' ? process.env.OWNERSHIP_LIVE_KEY : process.env.OWNERSHIP_LOCAL_KEY) || ''
    );
}

const validId = (id: unknown) =>
    typeof id === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
});

router.use(async (_req, res, next) => {
    if (workflowMode() === 'live') {
        if (!liveOwnershipEnabled()) return res.sendStatus(404);
        return next();
    }
    if (process.env.OWNERSHIP_WORKFLOW_LOCAL_ENABLED !== 'true') {
        return res.status(404).json({ message: 'Not available' });
    }

    try {
        const rows: any[] = await sequelize.query(
            'SELECT current_database() AS db, host(inet_server_addr()) AS host',
            { type: QueryTypes.SELECT }
        );

        if (rows[0]?.db !== 'pv_unified_local_v2' || rows[0]?.host !== '127.0.0.1') {
            return res.status(503).json({ message: 'Local database required' });
        }

        next();
    } catch {
        res.status(503).json({ message: 'Workflow unavailable' });
    }
});

router.use(verifyJwtMiddleware);

const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    keyGenerator: req => `ownership:${actor(req)}`,
    standardHeaders: true,
    legacyHeaders: false
});

const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 10 * 1024 * 1024,
        files: 1,
        // Bank code, account number, ownership, manual entry flag and holder name.
        fields: 5,
        fieldSize: 800,
        parts: 7
    }
}).single('document');

async function merchantFor(req: Request) {
    const merchants = await Merchant.findAll({
        where: { userId: actor(req) },
        limit: 2
    });

    return merchants.length === 1 ? merchants[0] : null;
}
async function rejectSuspendedSettlement(req:Request,res:Response,next:NextFunction) {
    try {
        const merchant = await merchantFor(req);
        if (merchant?.status==='suspended') return res.status(403).json({code:'MERCHANT_SUSPENDED',message:'Settlement changes are unavailable while your account is suspended.'});
        return next();
    } catch { return res.sendStatus(503); }
}

router.get('/merchant/requests', merchantOnly, async (req, res) => {
    try {
        const merchant = await merchantFor(req);
        if (!merchant) return res.sendStatus(404);

        const rows = await sequelize.query(
            `SELECT id, bank_code, account_last_four,
                    ownership_type, status, review_reason, created_at, updated_at
             FROM settlement_account_change_requests
             WHERE merchant_id = :merchantId AND gateway_mode = '${workflowMode()}'
             ORDER BY created_at DESC LIMIT 50`,
            {
                type: QueryTypes.SELECT,
                replacements: { merchantId: merchant.id }
            }
        );

        res.json(rows.map(row => ({
            ...row,
            live_activation_available: liveActivationEnabled()
        })));
    } catch {
        res.sendStatus(500);
    }
});

router.post('/merchant/requests', merchantOnly, rejectSuspendedSettlement, limiter, requireCurrentLegal, (req, res) => {
    if (activeUploads >= 2) {
        return res.status(429).json({
            message: 'Document inspection busy. Please retry.'
        });
    }

    activeUploads++;

    upload(req, res, async error => {
        let stage = 'load_merchant';
        try {
            // PAYVERIFY_MINIMAL_EVIDENCE_V1
            if (error) {
                console.warn('Settlement submission multipart rejected', {
                    code: error instanceof multer.MulterError ? error.code : 'INVALID_MULTIPART'
                });
                return res.status(400).json({
                    message: 'Invalid submission or document.'
                });
            }

            const merchant = await merchantFor(req);

            if (!merchant) return res.sendStatus(404);

            const { accountNumber, bankCode, ownership } = req.body;

            if (
                typeof accountNumber !== 'string' ||
                !/^\d{10}$/.test(accountNumber) ||
                typeof bankCode !== 'string' ||
                !/^\d{2,10}$/.test(bankCode) ||
                !['business', 'personal'].includes(ownership)
            ) {
                return res.status(400).json({
                    message: 'Invalid account details.'
                });
            }

            const manualName = req.body.submittedAccountName;
            const manualEntry = req.body.deferResolution === 'true' && manualName !== undefined;
            let submittedAccountName: string | undefined;
            if (manualEntry) {
                if (typeof manualName !== 'string' || manualName.trim().length < 2 ||
                    manualName.trim().length > 200 || /[\x00-\x1f\x7f]/.test(manualName)) {
                    return res.status(400).json({ message: 'Enter the account holder name as shown on the bank account.' });
                }
                submittedAccountName = manualName.trim();
            }

            let accountName: string | null = null;
            if (!manualEntry) {
                stage = 'verify_account';
                const key = settlementPaystackKey();
                if (!key) {
                    return res.status(503).json({ message: 'Settlement verification is unavailable.' });
                }
                try {
                    accountName = await resolvePaystackBankAccount(key, accountNumber, bankCode);
                    if (!accountName) return res.status(400).json({ message: 'Bank account could not be verified.' });
                } catch (error) {
                    if (!isTemporaryBankResolutionFailure(error)) throw error;
                    if (req.body.deferResolution !== 'true' || !req.file) {
                        return res.status(503).json({
                            code: 'BANK_RESOLUTION_TEMPORARILY_UNAVAILABLE',
                            message: 'Paystack verification is temporarily unavailable. Retry or submit ownership evidence for review.'
                        });
                    }
                }
            }
            const businessNameMatch = Boolean(accountName && isBusinessAccountMatch(ownership, accountName, merchant.name));

            const evidenceRequired = !businessNameMatch;

            if (evidenceRequired && !req.file) {
                return res.status(400).json({
                    code: 'OWNERSHIP_EVIDENCE_REQUIRED',
                    message: 'Minimum evidence of business and account ownership is required.'
                });
            }

            if (!evidenceRequired && req.file && req.body.deferResolution !== 'true') {
                return res.status(400).json({
                    code: 'UNNECESSARY_DOCUMENT',
                    message: 'Additional documents are not required for this submission.'
                });
            }

            const requestId = randomUUID();
            const documentId = randomUUID();
            const merchantId = merchant.id;
            const userId = actor(req);

            stage = 'inspect_evidence';
            const secured = req.file
                ? await new DocumentSecurityService().secure(
                    req.file.buffer,
                    req.file.mimetype
                )
                : null;

            stage = 'encrypt_evidence';
            let enc: DocumentEncryptionService;
            try {
                enc = encryption();
            } catch {
                console.error('Settlement submission unavailable: document encryption is not configured');
                return res.status(503).json({
                    code: 'SETTLEMENT_ENCRYPTION_UNAVAILABLE',
                    message: 'Settlement document storage is unavailable. Contact support before retrying.'
                });
            }

            const accountPayload = enc.encrypt(
                Buffer.from(JSON.stringify({
                    accountNumber,
                    bankCode,
                    accountName,
                    submittedAccountName,
                    ownership
                })),
                JSON.stringify([
                    'account', String(merchantId), requestId
                ])
            );

            const documentPayload = secured
                ? enc.encrypt(
                    secured.buffer,
                    JSON.stringify([
                        String(merchantId), requestId, documentId
                    ])
                )
                : null;

            stage = 'save_request';
            await sequelize.transaction(async transaction => {
                await assertCurrentLegalAcknowledgments(userId, transaction);
                await sequelize.query(
                    `INSERT INTO settlement_account_change_requests
                    (id, merchant_id, requested_by, bank_code,
                     account_last_four, encrypted_account, account_iv,
                     account_auth_tag, key_version, ownership_type, status, gateway_mode)
                    VALUES
                    (:requestId, :merchantId, :userId, :bankCode,
                     :lastFour, :ciphertext, :iv, :tag, :version,
                     :ownership, 'PENDING_REVIEW', '${workflowMode()}')`,
                    {
                        transaction,
                        replacements: {
                            requestId, merchantId, userId, bankCode,
                            lastFour: accountNumber.slice(-4),
                            ciphertext: accountPayload.ciphertext,
                            iv: accountPayload.iv,
                            tag: accountPayload.authTag,
                            version: accountPayload.keyVersion,
                            ownership
                        }
                    }
                );

                if (secured && documentPayload) {
                    await sequelize.query(
                        `INSERT INTO settlement_ownership_documents
                        (id, request_id, merchant_id, ciphertext,
                         mime_type, size_bytes, sha256, original_sha256,
                         iv, auth_tag, key_version, scanned_at)
                        VALUES
                        (:documentId, :requestId, :merchantId, :ciphertext,
                         :mime, :size, :sha256, :originalSha256,
                         :iv, :tag, :version, :scannedAt)`,
                        {
                            transaction,
                            replacements: {
                                documentId, requestId, merchantId,
                                ciphertext: documentPayload.ciphertext,
                                mime: secured.mimeType,
                                size: secured.size,
                                sha256: secured.sha256,
                                originalSha256: secured.originalSha256,
                                iv: documentPayload.iv,
                                tag: documentPayload.authTag,
                                version: documentPayload.keyVersion,
                                scannedAt: secured.scannedAt
                            }
                        }
                    );
                }

                await sequelize.query(
                    `INSERT INTO settlement_account_audit_events
                     (request_id, actor_user_id, event_type)
                     VALUES (:requestId, :userId, 'EVIDENCE_SAVED')`,
                    {
                        transaction,
                        replacements: { requestId, userId }
                    }
                );

                if (merchant.status === 'approved') await sequelize.query(
                    `INSERT INTO settlement_notification_outbox
                     (request_id, recipient_type, event_type)
                     VALUES
                     (:requestId, 'admin', 'REVIEW_REQUIRED'),
                     (:requestId, 'merchant', 'SUBMISSION_RECEIVED')`,
                    {
                        transaction,
                        replacements: { requestId }
                    }
                );
            });

            return res.status(201).json({
                requestId,
                status: 'PENDING_REVIEW',
                verificationPending: !accountName,
                message: 'Settlement evidence saved.'
            });

        } catch (error: any) {
            if (error instanceof LegalRequirementError) return res.status(error.status).json({ code: error.code, message: error.message });
            if (error?.name === 'SequelizeUniqueConstraintError') {
                return res.status(409).json({
                    message: 'An active request already exists.'
                });
            }

            if (error?.code === 'SECURITY_INSPECTION_UNAVAILABLE') {
                return res.status(503).json({
                    message: 'Security inspection unavailable. Try again later.'
                });
            }
            if (error instanceof DocumentSecurityError) {
                return res.status(422).json({ code: error.code, message: error.message });
            }
            const sqlState = error?.parent?.code;
            console.error('Settlement submission failed', {
                stage,
                type: error instanceof Error ? error.name : 'UnknownError',
                sqlState: typeof sqlState === 'string' && /^[A-Z0-9]{5}$/.test(sqlState) ? sqlState : undefined
            });
            if (stage === 'verify_account' && [400, 404, 422].includes(error?.response?.status)) {
                return res.status(422).json({
                    code: 'SETTLEMENT_ACCOUNT_UNRESOLVED',
                    message: 'Paystack could not verify this account. Check the bank and account number, or enter the holder name manually.'
                });
            }
            const failures: Record<string, { code: string; message: string }> = {
                load_merchant: { code: 'SETTLEMENT_PROFILE_UNAVAILABLE', message: 'We could not load your merchant profile. Refresh and try again.' },
                verify_account: { code: 'SETTLEMENT_RESOLVER_ERROR', message: 'Paystack verification could not be completed. Retry or enter the holder name manually.' },
                inspect_evidence: { code: 'SETTLEMENT_INSPECTION_ERROR', message: 'The evidence file could not be inspected. Try a different JPEG or PNG.' },
                encrypt_evidence: { code: 'SETTLEMENT_ENCRYPTION_UNAVAILABLE', message: 'The server could not secure the settlement details. Contact support before retrying.' },
                save_request: { code: 'SETTLEMENT_SAVE_FAILED', message: 'The server could not save your settlement request. Refresh request history before retrying. If this persists, contact support with code SETTLEMENT_SAVE_FAILED.' }
            };
            return res.status(503).json(failures[stage]);
        } finally {
            activeUploads--;
        }
    });
});

const adminPage = (value: unknown) => Math.min(10000, Math.max(1, Number(value) || 1)) | 0;
const applicationIdPattern = /^[1-9]\d{0,18}$/;

router.get('/admin/application-directory', adminOnly, async (req, res) => {
    const page = adminPage(req.query.page);
    const q = String(req.query.q ?? '').trim().slice(0, 100);
    const status = String(req.query.status ?? '').trim().slice(0, 40);
    const date = String(req.query.date ?? '');
    try {
        const replacements = { mode: workflowMode(), offset: (page-1)*20, q, status,
            date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '' };
        const [counts, rows, [changes]] = await Promise.all([
            sequelize.query(`SELECT status,count(*)::int AS count FROM public.merchant_onboarding_applications
                WHERE gateway_mode=:mode GROUP BY status`, { type: QueryTypes.SELECT, replacements }),
            sequelize.query(`SELECT a.id::text, a.status, a.submitted_at, m.name, count(*) OVER()::int AS total,
                    r.ownership_type, (m.paystack_subaccount_code IS NOT NULL AND m.paystack_subaccount_id>0) AS linked
                FROM public.merchant_onboarding_applications a JOIN public.merchants m ON m.id=a.merchant_id
                LEFT JOIN public.settlement_account_change_requests r ON r.id=a.request_id
                WHERE a.gateway_mode=:mode AND (:status = '' OR a.status=:status)
                  AND (:q = '' OR strpos(lower(m.name),lower(:q))>0 OR a.id::text=:q)
                  AND (:date = '' OR to_char(a.submitted_at AT TIME ZONE 'UTC','YYYY-MM-DD')=:date)
                ORDER BY a.submitted_at DESC,a.id DESC LIMIT 20 OFFSET :offset`, { type: QueryTypes.SELECT,replacements }),
            sequelize.query<{count:number}>(`SELECT count(*)::int AS count
                FROM public.settlement_account_change_requests r JOIN public.merchants m ON m.id=r.merchant_id
                WHERE r.gateway_mode=:mode AND m.status='approved'
                  AND r.status IN ('PENDING_REVIEW','ADDITIONAL_INFORMATION_REQUIRED','APPROVED','ACTIVATION_PENDING','RECONCILIATION_REQUIRED')
                  AND NOT EXISTS (SELECT 1 FROM public.merchant_onboarding_applications a WHERE a.request_id=r.id)`,
                {type:QueryTypes.SELECT,replacements})
        ]);
        return res.json({ rows,counts,openSettlementChanges:changes.count });
    } catch { return res.status(503).json({ message:'Application directory unavailable.' }); }
});

router.get('/admin/application-directory/:id', adminOnly, async (req, res) => {
    if (!applicationIdPattern.test(String(req.params.id))) return res.sendStatus(400);
    try {
        const replacements = { id: req.params.id, mode: workflowMode(), policyVersion: MerchantOnboardingPolicy.eligibilityVersion,
            minimumAge: MerchantOnboardingPolicy.minimumAge };
        const [row] = await sequelize.query<{ user_id:number } & Record<string,unknown>>(`SELECT a.id::text,a.user_id,a.status,a.submitted_at,a.review_reason,
            a.merchant_response,a.submitted_snapshot,a.internal_review_note,a.gateway_mode,a.request_id,m.id AS merchant_id,m.name,
            m.cac_number,m.representative_name,m.phone,u.email,u.email_verified_at,m.bank_name,m.status AS merchant_status,
            COALESCE(r.account_last_four,right(m.account_number,4)) AS account_last_four,
            r.bank_code,r.ownership_type,r.status AS settlement_status,
            COALESCE(char_length(trim(m.name)) BETWEEN 2 AND 200 AND char_length(trim(m.representative_name)) BETWEEN 2 AND 200
              AND m.phone ~ '^[+][1-9][0-9]{7,14}$',false) AS business_complete,
            COALESCE(m.paystack_subaccount_code ~ '^ACCT_[A-Za-z0-9]{1,95}$' AND m.paystack_subaccount_id>0,false) AS linked,
            (a.submitted_snapshot IS NOT NULL AND (a.submitted_snapshot->>'business_name' IS DISTINCT FROM m.name
              OR a.submitted_snapshot->>'representative' IS DISTINCT FROM m.representative_name
              OR a.submitted_snapshot->>'phone' IS DISTINCT FROM m.phone
              OR a.submitted_snapshot->>'email' IS DISTINCT FROM u.email
              OR a.submitted_snapshot->>'registration_number' IS DISTINCT FROM m.cac_number)
              ) AS profile_changed
            FROM public.merchant_onboarding_applications a JOIN public.merchants m ON m.id=a.merchant_id
            JOIN public.users u ON u.id=a.user_id LEFT JOIN public.settlement_account_change_requests r ON r.id=a.request_id
            WHERE a.id=:id AND a.gateway_mode=:mode`, { type: QueryTypes.SELECT,replacements });
        if (!row) return res.sendStatus(404);
        const { user_id, ...application } = row;
        const [eligibility,legal,history,legalRestriction] = await Promise.all([
            sequelize.query(`SELECT e.policy_version,e.age_confirmed,e.authorized_representative_confirmed,
                (e.policy_version=:policyVersion AND e.minimum_age=:minimumAge
                  AND e.age_confirmed AND e.authorized_representative_confirmed) AS current,
                (to_jsonb(e)->>'attested_at') AS attested_at FROM public.merchant_eligibility_attestations e
                JOIN public.merchant_onboarding_applications a ON a.merchant_id=e.merchant_id AND a.user_id=e.user_id
                WHERE a.id=:id`, { type:QueryTypes.SELECT,replacements }),
            sequelize.query(`SELECT d.document_type,d.version,k.acknowledged_at,
                CASE WHEN left(d.content,10)='LOCAL TEST' THEN 'LOCAL TEST' ELSE 'Production scope' END AS scope
                FROM public.merchant_onboarding_applications a JOIN public.user_legal_acknowledgments k ON k.user_id=a.user_id
                JOIN public.legal_documents d ON d.id=k.legal_document_id WHERE a.id=:id ORDER BY k.acknowledged_at DESC`,
                { type:QueryTypes.SELECT,replacements }),
            sequelize.query(`SELECT status,reason,merchant_response,reviewer_id,recorded_at
                FROM public.onboarding_application_history WHERE application_id=:id ORDER BY id DESC`,
                { type:QueryTypes.SELECT,replacements }),
            assertCurrentLegalAcknowledgments(user_id, undefined, workflowMode()==='live' ? 'live' : 'onboarding')
                .then(()=>null)
                .catch(error=>error instanceof LegalRequirementError ? error.message : 'Current legal acknowledgments could not be verified.')
        ]);
        return res.json({ application:{...application,current_legal:!legalRestriction,
            operational_status:operationalStatus(String(application.merchant_status),application.linked===true,String(application.status))}, eligibility, legal, history,
            restrictions: [
                ...(legalRestriction ? [legalRestriction] : []),
                ...(!liveActivationEnabled() ? ['Live activation authorization is unavailable.'] : []),
                ...(workflowMode()==='test' ? ['Local-test legal agreements cannot authorize live activation.'] : [])
            ] });
    } catch { return res.status(503).json({ message:'Application details unavailable.' }); }
});

router.get('/admin/notifications', adminOnly, async (req,res) => {
    const replacements = { adminId:actor(req),mode:workflowMode(),offset:(adminPage(req.query.page)-1)*20,
        unreadOnly:req.query.unread==='true' };
    try {
        const [rows, count] = await Promise.all([
            sequelize.query(`SELECT o.id::text,o.event_type,o.created_at,o.application_id::text,o.request_id,
                CASE WHEN o.merchant_event_id IS NOT NULL THEN m.id END AS merchant_id,
                m.name, n.read_at IS NOT NULL AS is_read, COALESCE(ed.status,'queued') AS email_status
                FROM public.settlement_notification_outbox o JOIN public.settlement_notification_context c ON c.id=o.id
                JOIN public.merchants m ON m.id=c.merchant_id
                LEFT JOIN public.admin_onboarding_notification_reads n ON n.notification_id=o.id AND n.admin_id=:adminId
                LEFT JOIN public.settlement_notification_deliveries ed ON ed.outbox_id=o.id AND ed.channel='email'
                WHERE o.recipient_type='admin' AND c.gateway_mode=:mode AND (NOT :unreadOnly OR n.read_at IS NULL)
                ORDER BY o.id DESC LIMIT 21 OFFSET :offset`, { type:QueryTypes.SELECT,replacements }),
            sequelize.query<{unread:number}>(`SELECT count(*)::int AS unread FROM public.settlement_notification_outbox o
                JOIN public.settlement_notification_context c ON c.id=o.id WHERE o.recipient_type='admin' AND c.gateway_mode=:mode
                AND NOT EXISTS(SELECT 1 FROM public.admin_onboarding_notification_reads n
                    WHERE n.notification_id=o.id AND n.admin_id=:adminId)`, { type:QueryTypes.SELECT,replacements })
        ]);
        return res.json({ rows:rows.slice(0,20), hasMore:rows.length>20, unread:count[0]?.unread ?? 0 });
    } catch { return res.status(503).json({message:'Notifications unavailable.'}); }
});

router.post('/admin/notifications/read', adminOnly, async (req,res) => {
    const id = req.body?.id;
    if (id !== 'all' && (typeof id !== 'string' || !applicationIdPattern.test(id))) return res.sendStatus(400);
    try {
        await sequelize.query(`INSERT INTO public.admin_onboarding_notification_reads(notification_id,admin_id)
            SELECT o.id,:adminId FROM public.settlement_notification_outbox o
            JOIN public.settlement_notification_context c ON c.id=o.id WHERE o.recipient_type='admin'
            AND c.gateway_mode=:mode AND (:id = 'all' OR o.id::text=:id) ON CONFLICT DO NOTHING`,
            { replacements:{ id,adminId:actor(req),mode:workflowMode() } });
        return res.sendStatus(204);
    } catch { return res.status(503).json({message:'Read status could not be saved.'}); }
});

router.get('/admin/applications', adminOnly, async (_req, res) => {
    try {
        const rows = await sequelize.query(
            `SELECT a.id::text,a.merchant_id,m.name,a.request_id,a.status,a.submitted_at,a.merchant_response
             FROM public.merchant_onboarding_applications a JOIN public.merchants m ON m.id=a.merchant_id
             WHERE a.gateway_mode=:mode AND a.status IN
                ('UNDER_REVIEW','ADDITIONAL_INFORMATION_REQUIRED','SETTLEMENT_APPROVED','RECONCILIATION_REQUIRED')
             ORDER BY a.submitted_at LIMIT 100`,
            { type: QueryTypes.SELECT, replacements: { mode: workflowMode() } }
        );
        return res.json(rows);
    } catch {
        return res.status(503).json({ message: 'Application review queue unavailable.' });
    }
});

router.post('/admin/applications/:id/decision', adminOnly, limiter, async (req, res) => {
    const id = req.params.id;
    const { decision, reason, internalNote = '' } = req.body ?? {};
    if (typeof id !== 'string' || !/^[1-9]\d{0,18}$/.test(id) ||
        !['ADDITIONAL_INFORMATION_REQUIRED','REJECTED'].includes(decision) ||
        typeof internalNote !== 'string' || internalNote.length > 1000 || typeof reason !== 'string' || reason.trim().length < 10 || reason.trim().length > 500) return res.sendStatus(400);
    try {
        await reviewLinkedApplication(id, actor(req), decision, reason.trim(), internalNote.trim());
        return res.json({ status: decision });
    } catch (error) {
        if (error instanceof ApplicationRequirementError) return res.status(409).json({ message: error.message });
        return res.status(503).json({ message: 'Review update could not be recorded.' });
    }
});

router.get('/admin/legacy-merchants', adminOnly, async (req, res) => {
    if (!legacyReconciliationEnabled()) return res.sendStatus(404);
    const merchantId = req.query.merchantId === undefined ? null : Number(req.query.merchantId);
    if (merchantId !== null && (!Number.isSafeInteger(merchantId) || merchantId <= 0)) return res.sendStatus(400);
    try {
        const rows = await sequelize.query(
            `SELECT m.id,m.name FROM public.merchants m
             JOIN public.users u ON u.id=m."userId"
             WHERE m.status='pending' AND u.role='merchant'
               AND (CAST(:merchantId AS bigint) IS NULL OR m.id=:merchantId)
               AND EXISTS (SELECT 1 FROM public.merchant_onboarding_applications a WHERE a.merchant_id=m.id
                   AND a.gateway_mode='live' AND a.request_id IS NULL AND a.status='UNDER_REVIEW')
               AND m.paystack_subaccount_code ~ '^ACCT_[A-Za-z0-9]{1,95}$' AND m.paystack_subaccount_id>0
             ORDER BY m.id LIMIT 100`, { type: QueryTypes.SELECT, replacements: { merchantId } }
        );
        return res.json(rows);
    } catch {
        return res.status(503).json({ message: 'Legacy review queue unavailable.' });
    }
});

router.post('/admin/legacy-merchants/:id/reconcile', adminOnly, limiter, async (req, res) => {
    if (!legacyReconciliationEnabled()) return res.sendStatus(404);
    const id = Number(req.params.id);
    const reason = req.body?.reason;
    if (req.body?.confirmIndependentReview !== true || !Number.isSafeInteger(id) || id <= 0 ||
        typeof reason !== 'string' || reason.trim().length < 10 || reason.trim().length > 500) {
        return res.status(400).json({ message: 'Independent review confirmation and a review reason are required.' });
    }
    try {
        await reconcileLegacyMerchant(id, actor(req), reason);
        return res.json({ status: 'approved' });
    } catch (error) {
        if (error instanceof LegalRequirementError) {
            return res.status(error.status).json({ code: error.code, message: error.message });
        }
        return res.status(409).json({ message: 'Verify the saved settlement evidence and the merchant’s outstanding onboarding requirements.' });
    }
});

router.get('/admin/requests', adminOnly, async (_req, res) => {
    try {
        const rows = await sequelize.query(
            `SELECT r.id, r.merchant_id, m.name AS business_name,
                    r.bank_code, r.account_last_four,
                    r.ownership_type, r.status, r.gateway_mode, r.created_at
             FROM settlement_account_change_requests r
             JOIN merchants m ON m.id = r.merchant_id
             WHERE r.gateway_mode = '${workflowMode()}'
               AND (m.status='approved' OR EXISTS (SELECT 1 FROM public.merchant_onboarding_applications a
                   WHERE a.request_id=r.id AND a.gateway_mode=r.gateway_mode))
             ORDER BY r.created_at DESC LIMIT 100`,
            { type: QueryTypes.SELECT }
        );

        res.json(rows);
    } catch {
        res.sendStatus(500);
    }
});

router.get('/admin/requests/:id/documents', adminOnly, async (req, res) => {
    if (!validId(req.params.id)) return res.sendStatus(400);

    try {
        const rows = await sequelize.query(
            `SELECT id, mime_type, size_bytes, scanned_at
             FROM settlement_ownership_documents
             WHERE request_id = :id AND request_id IN (SELECT id FROM public.settlement_account_change_requests WHERE gateway_mode = '${workflowMode()}')`,
            {
                type: QueryTypes.SELECT,
                replacements: { id: req.params.id }
            }
        );

        res.json(rows);
    } catch {
        res.sendStatus(500);
    }
});

router.get('/admin/documents/:id', adminOnly, async (req, res) => {
    if (!validId(req.params.id)) return res.sendStatus(400);

    try {
        const document = await sequelize.transaction(async transaction => {
            const rows: any[] = await sequelize.query(
                `SELECT * FROM settlement_ownership_documents
                 WHERE id = :id AND request_id IN (SELECT id FROM public.settlement_account_change_requests WHERE gateway_mode = '${workflowMode()}')`,
                {
                    transaction,
                    type: QueryTypes.SELECT,
                    replacements: { id: req.params.id }
                }
            );

            const row = rows[0];
            if (!row) return null;

            const buffer = encryption().decrypt({
                ciphertext: row.ciphertext,
                iv: row.iv,
                authTag: row.auth_tag,
                keyVersion: row.key_version
            }, JSON.stringify([
                String(row.merchant_id),
                row.request_id,
                row.id
            ]));

            if (
                createHash('sha256').update(buffer).digest('hex') !== row.sha256
            ) {
                throw new Error('Integrity check failed');
            }

            await sequelize.query(
                `INSERT INTO settlement_account_audit_events
                 (request_id, actor_user_id, event_type)
                 VALUES (:requestId, :userId, 'DOCUMENT_ACCESSED')`,
                {
                    transaction,
                    replacements: {
                        requestId: row.request_id,
                        userId: actor(req)
                    }
                }
            );

            return { buffer, mime: row.mime_type };
        });

        if (!document) return res.sendStatus(404);

        res.setHeader('Content-Type', document.mime);
        res.setHeader('Content-Disposition', 'attachment; filename="ownership-document"');
        res.send(document.buffer);
    } catch {
        res.sendStatus(500);
    }
});

router.post('/admin/requests/:id/decision', adminOnly, async (req, res) => {
    const id = req.params.id;
    const decision = req.body?.decision;
    const reason = req.body?.reason;
    const note = req.body?.internalNote ?? '';
    if (typeof note !== 'string' || note.length>1000) return res.sendStatus(400);
    const reviewedCode: unknown = req.body?.existingSubaccountCode ?? null;

    if (
        !validId(id) ||
        !['APPROVED', 'REJECTED', 'ADDITIONAL_INFORMATION_REQUIRED'].includes(decision) ||
        typeof reason !== 'string' ||
        !reason.trim() ||
        reason.length > 1000 ||
        (reviewedCode !== null && (workflowMode() !== 'live' || decision !== 'APPROVED' ||
            typeof reviewedCode !== 'string' || !/^ACCT_[A-Za-z0-9]{1,95}$/.test(reviewedCode)))
    ) {
        return res.sendStatus(400);
    }

    try {
        const changed = await sequelize.transaction(async transaction => {
            const rows: any[] = await sequelize.query(
                `SELECT r.id, r.merchant_id, r.requested_by, r.status, r.encrypted_account, r.account_iv,
                        r.account_auth_tag, r.key_version, r.bank_code, r.account_last_four, r.ownership_type,
                        a.id IS NOT NULL AS has_application,
                        m.status AS merchant_status,
                        EXISTS (SELECT 1 FROM public.merchant_eligibility_attestations e
                            WHERE e.merchant_id=m.id AND e.user_id=u.id AND e.policy_version=:policyVersion
                              AND e.minimum_age=:minimumAge AND e.age_confirmed AND e.authorized_representative_confirmed) AS current_eligibility,
                        (a.submitted_snapshot IS NOT NULL AND (
                             a.submitted_snapshot->>'business_name' IS DISTINCT FROM m.name
                             OR a.submitted_snapshot->>'representative' IS DISTINCT FROM m.representative_name
                             OR a.submitted_snapshot->>'phone' IS DISTINCT FROM m.phone
                             OR a.submitted_snapshot->>'registration_number' IS DISTINCT FROM m.cac_number
                             OR a.submitted_snapshot->>'email' IS DISTINCT FROM u.email)) AS profile_changed,
                        u.email_verified_at IS NOT NULL AND char_length(trim(m.representative_name))>=2
                             AND m.phone ~ '^[+][1-9][0-9]{7,14}$' AS current_profile_ready
                 FROM settlement_account_change_requests r JOIN public.merchants m ON m.id=r.merchant_id
                 JOIN public.users u ON u.id=r.requested_by
                 LEFT JOIN public.merchant_onboarding_applications a ON a.request_id=r.id
                 WHERE r.id = :id AND r.gateway_mode = '${workflowMode()}'
                   AND (m.status='approved' OR EXISTS (SELECT 1 FROM public.merchant_onboarding_applications a WHERE a.request_id=r.id))
                 FOR UPDATE OF r`,
                {
                    transaction,
                    type: QueryTypes.SELECT,
                    replacements: { id,policyVersion:MerchantOnboardingPolicy.eligibilityVersion,minimumAge:MerchantOnboardingPolicy.minimumAge }
                }
            );

            const row = rows[0];
            const userId = actor(req);

            if (
                !row ||
                row.status !== 'PENDING_REVIEW' ||
                Number(row.requested_by) === userId
            ) return false;

            if (row.has_application && decision === 'APPROVED') {
                if (['suspended','rejected'].includes(row.merchant_status)) {
                    throw new ApplicationRequirementError('The merchant account is ineligible for approval.');
                }
                if (!row.current_eligibility) {
                    throw new ApplicationRequirementError('The merchant must record the current eligibility attestation.');
                }
                if (!row.current_profile_ready || (row.profile_changed && req.body?.confirmRevalidatedProfile !== true)) {
                    throw new ApplicationRequirementError('Revalidate the current business details before approving.');
                }
                await assertCurrentLegalAcknowledgments(Number(row.requested_by), transaction,
                    workflowMode()==='live' ? 'live' : 'onboarding');
            }
            if (decision === 'APPROVED') {
                const enc = encryption();
                const context = JSON.stringify(['account', String(row.merchant_id), row.id]);
                const account = JSON.parse(enc.decrypt({
                    ciphertext: row.encrypted_account, iv: row.account_iv, authTag: row.account_auth_tag, keyVersion: row.key_version
                }, context).toString('utf8'));
                if (!account.accountName) {
                    const key = settlementPaystackKey();
                    if (!key || typeof account.accountNumber !== 'string' || !/^\d{10}$/.test(account.accountNumber) ||
                        account.accountNumber.slice(-4) !== row.account_last_four || account.bankCode !== row.bank_code ||
                        account.ownership !== row.ownership_type) {
                        throw new ApplicationRequirementError('Paystack bank verification is required before approval.');
                    }
                    try {
                        account.accountName = await resolvePaystackBankAccount(key, account.accountNumber, account.bankCode);
                    } catch {
                        throw new ApplicationRequirementError('Paystack could not verify the account. Retry verification before approving.');
                    }
                    if (!account.accountName) throw new ApplicationRequirementError('Paystack could not match the bank account.');
                    const verified = enc.encrypt(Buffer.from(JSON.stringify(account)), context);
                    await sequelize.query(`
                        UPDATE settlement_account_change_requests
                        SET encrypted_account=:ciphertext, account_iv=:iv, account_auth_tag=:authTag, key_version=:keyVersion
                        WHERE id=:id
                    `, { transaction, replacements: { id, ...verified } });
                    return 'verification_completed';
                }
            }
            if (row.has_application && note.trim()) await sequelize.query(
                'UPDATE public.merchant_onboarding_applications SET internal_review_note=:note WHERE request_id=:id',
                { transaction, replacements:{ id, note:note.trim() } });
            if (reviewedCode) {
                const linked = await sequelize.query(
                    `SELECT 1 FROM public.merchants
                     WHERE id <> :merchantId AND trim(paystack_subaccount_code) = :reviewedCode`,
                    { type: QueryTypes.SELECT, transaction, replacements: { merchantId: row.merchant_id, reviewedCode } }
                );
                if (linked.length) return false;
            }
            await sequelize.query(
                `UPDATE settlement_account_change_requests
                 SET status = :decision,
                     reviewed_by = :userId,
                     reviewed_subaccount_code = :reviewedCode,
                     review_reason = :reason,
                     reviewed_at = NOW(),
                     updated_at = NOW()
                 WHERE id = :id`,
                {
                    transaction,
                    replacements: { id, decision, userId, reason, reviewedCode }
                }
            );

            await sequelize.query(
                `INSERT INTO settlement_account_audit_events
                 (request_id, actor_user_id, event_type)
                 VALUES (:id, :userId, :decision)`,
                {
                    transaction,
                    replacements: { id, userId, decision }
                }
            );

            if (!row.has_application) await sequelize.query(
                `INSERT INTO settlement_notification_outbox
                 (request_id, recipient_type, event_type)
                 VALUES (:id, 'merchant', :decision)`,
                {
                    transaction,
                    replacements: { id, decision }
                }
            );

            return true;
        });

        if (changed === 'verification_completed') return res.status(409).json({
            code: 'BANK_VERIFICATION_COMPLETED',
            message: 'Paystack verified the account. Review the account holder and ownership evidence before approving.'
        });
        if (!changed) return res.sendStatus(409);

        res.json({
            status: decision,
            activationAllowed: false
        });
    } catch (error) {
        if (error instanceof ApplicationRequirementError) return res.status(409).json({ message:error.message });
        if (error instanceof LegalRequirementError) return res.status(error.status).json({message:error.message});
        res.sendStatus(500);
    }
});


router.post('/merchant/requests/:id/resubmit',
    merchantOnly, rejectSuspendedSettlement, limiter, requireCurrentLegal, (req, res) => {

    const id = req.params.id;

    if (!validId(id)) return res.sendStatus(400);

    if (activeUploads >= 2) {
        return res.status(429).json({
            message: 'Document inspection busy. Please retry.'
        });
    }

    activeUploads++;

    upload(req, res, async error => {
        try {
            if (error || !req.file) {
                return res.status(400).json({
                    message: 'A valid JPEG or PNG is required.'
                });
            }

            const merchant = await merchantFor(req);

            if (!merchant) return res.sendStatus(404);

            const merchantId = merchant.id;
            const userId = actor(req);

            const eligible = await sequelize.query(
                `SELECT id
                 FROM settlement_account_change_requests
                 WHERE id = :id AND gateway_mode = '${workflowMode()}'
                   AND merchant_id = :merchantId
                   AND status = 'ADDITIONAL_INFORMATION_REQUIRED'`,
                {
                    type: QueryTypes.SELECT,
                    replacements: { id, merchantId }
                }
            );

            if (!eligible.length) return res.sendStatus(409);

            const documentId = randomUUID();

            const secured =
                await new DocumentSecurityService().secure(
                    req.file.buffer,
                    req.file.mimetype
                );

            const payload = encryption().encrypt(
                secured.buffer,
                JSON.stringify([
                    String(merchantId), id, documentId
                ])
            );

            const changed = await sequelize.transaction(
                async transaction => {
                await assertCurrentLegalAcknowledgments(userId, transaction);

                const rows: any[] = await sequelize.query(
                    `SELECT id, status
                     FROM settlement_account_change_requests
                     WHERE id = :id AND gateway_mode = '${workflowMode()}'
                       AND merchant_id = :merchantId
                     FOR UPDATE`,
                    {
                        transaction,
                        type: QueryTypes.SELECT,
                        replacements: { id, merchantId }
                    }
                );

                if (
                    rows[0]?.status !==
                    'ADDITIONAL_INFORMATION_REQUIRED'
                ) return false;

                await sequelize.query(
                    `INSERT INTO settlement_ownership_documents
                    (id, request_id, merchant_id, ciphertext,
                     mime_type, size_bytes, sha256,
                     original_sha256, iv, auth_tag,
                     key_version, scanned_at)
                    VALUES
                    (:documentId, :id, :merchantId,
                     :ciphertext, :mime, :size, :sha256,
                     :originalSha256, :iv, :tag,
                     :version, :scannedAt)`,
                    {
                        transaction,
                        replacements: {
                            documentId, id, merchantId,
                            ciphertext: payload.ciphertext,
                            mime: secured.mimeType,
                            size: secured.size,
                            sha256: secured.sha256,
                            originalSha256: secured.originalSha256,
                            iv: payload.iv,
                            tag: payload.authTag,
                            version: payload.keyVersion,
                            scannedAt: secured.scannedAt
                        }
                    }
                );

                await sequelize.query(
                    `UPDATE settlement_account_change_requests
                     SET status = 'PENDING_REVIEW',
                         reviewed_by = NULL,
                         reviewed_at = NULL,
                         updated_at = NOW()
                     WHERE id = :id`,
                    {
                        transaction,
                        replacements: { id }
                    }
                );

                await sequelize.query(
                    `INSERT INTO settlement_account_audit_events
                     (request_id, actor_user_id, event_type)
                     VALUES (:id, :userId, 'RESUBMITTED')`,
                    {
                        transaction,
                        replacements: { id, userId }
                    }
                );

                await sequelize.query(
                    `INSERT INTO settlement_notification_outbox
                     (request_id, recipient_type, event_type)
                     SELECT :id, notice.recipient_type, notice.event_type
                     FROM (VALUES ('admin','REVIEW_REQUIRED'),('merchant','RESUBMITTED')) notice(recipient_type,event_type)
                     WHERE NOT EXISTS (SELECT 1 FROM public.merchant_onboarding_applications a WHERE a.request_id=:id)`,
                    {
                        transaction,
                        replacements: { id }
                    }
                );

                return true;
            });

            if (!changed) return res.sendStatus(409);

            return res.json({
                requestId: id,
                status: 'PENDING_REVIEW',
                message: 'Additional evidence received.'
            });

        } catch (error: any) {
            if (error instanceof LegalRequirementError) return res.status(error.status).json({ code: error.code, message: error.message });
            if (
                error?.code ===
                'SECURITY_INSPECTION_UNAVAILABLE'
            ) {
                return res.status(503).json({
                    message: 'Security inspection unavailable.'
                });
            }

            return res.status(400).json({
                message: 'Additional evidence could not be accepted.'
            });

        } finally {
            activeUploads--;
        }
    });
});

router.get('/admin/requests/:id/account-holder',
    adminOnly, limiter, async (req, res) => {

    const id = req.params.id;

    if (!validId(id)) return res.sendStatus(400);

    try {
        const result = await sequelize.transaction(
            async transaction => {

            const rows: any[] = await sequelize.query(
                `SELECT id, merchant_id, encrypted_account,
                        account_iv, account_auth_tag,
                        key_version, account_last_four,
                        bank_code, ownership_type
                 FROM settlement_account_change_requests
                 WHERE id = :id AND gateway_mode = '${workflowMode()}'`,
                {
                    transaction,
                    type: QueryTypes.SELECT,
                    replacements: { id }
                }
            );

            const row = rows[0];

            if (!row) return null;

            const decrypted = encryption().decrypt(
                {
                    ciphertext: row.encrypted_account,
                    iv: row.account_iv,
                    authTag: row.account_auth_tag,
                    keyVersion: row.key_version
                },
                JSON.stringify([
                    'account',
                    String(row.merchant_id),
                    row.id
                ])
            );

            const account = JSON.parse(
                decrypted.toString('utf8')
            );

            await sequelize.query(
                `INSERT INTO settlement_account_audit_events
                 (request_id, actor_user_id, event_type)
                 VALUES (:id, :userId, 'ACCOUNT_HOLDER_ACCESSED')`,
                {
                    transaction,
                    replacements: {
                        id,
                        userId: actor(req)
                    }
                }
            );

            return {
                accountName: account.accountName,
                submittedAccountName: account.submittedAccountName,
                accountLastFour: row.account_last_four,
                bankCode: row.bank_code,
                ownershipType: row.ownership_type
            };
        });

        if (!result) return res.sendStatus(404);

        return res.json(result);

    } catch {
        return res.sendStatus(500);
    }
});

router.post('/merchant/requests/:id/activate-mock', merchantOnly, rejectSuspendedSettlement, limiter, requireCurrentLegal, async (req, res) => {
    if (process.env.OWNERSHIP_ACTIVATION_MOCK_ENABLED !== 'true' || process.env.NODE_ENV === 'production') return res.sendStatus(404);
    const id = req.params.id;
    const password = req.body?.password;
    if (!validId(id) || typeof password !== 'string' || !password || Buffer.byteLength(password, 'utf8') > 72) return res.sendStatus(400);
    try {
        const merchant = await merchantFor(req);
        if (!merchant) return res.sendStatus(404);
        const userId = actor(req);
        const { User } = await import('../models/User');
        const user = await User.findByPk(userId);
        if (!user || user.role !== 'merchant' || !(await user.comparePassword(password))) return res.status(403).json({message:'Authentication failed.'});
        const outcome = await sequelize.transaction(async transaction => {
                await assertCurrentLegalAcknowledgments(userId, transaction);
            const db: any[] = await sequelize.query('SELECT current_database() AS db, host(inet_server_addr()) AS host', {type:QueryTypes.SELECT, transaction});
            if (db[0]?.db !== 'pv_unified_local_v2' || db[0]?.host !== '127.0.0.1') throw new Error('Local database required');
            const replacements = {id, merchantId:merchant.id, userId};
            const rows: any[] = await sequelize.query(`SELECT * FROM settlement_account_change_requests WHERE id=:id AND merchant_id=:merchantId AND requested_by=:userId AND gateway_mode='test' FOR UPDATE`, {type:QueryTypes.SELECT, transaction, replacements});
            const row = rows[0];
            if (!row) return 'NOT_FOUND';
            if (row.status === 'SIMULATED_ACTIVATED') return 'SIMULATED_ACTIVATED';
            if (row.status !== 'APPROVED' || !row.reviewed_by || row.reviewed_by === userId) return 'NOT_APPROVED';
            const account = JSON.parse(encryption().decrypt({ciphertext:row.encrypted_account,iv:row.account_iv,authTag:row.account_auth_tag,keyVersion:row.key_version}, JSON.stringify(['account',String(merchant.id),id])).toString('utf8'));
            if (typeof account.accountNumber !== 'string' || !/^\d{10}$/.test(account.accountNumber) || account.accountNumber.slice(-4) !== row.account_last_four || account.bankCode !== row.bank_code || !account.accountName || account.ownership !== row.ownership_type) throw new Error('Account integrity failure');
            // Mock gateway: record only masked details. Never update merchants or Paystack.
            await sequelize.query(`INSERT INTO settlement_mock_activations(request_id,merchant_id,activated_by,bank_code,account_last_four) VALUES (:id,:merchantId,:userId,:bankCode,:lastFour)`, {transaction,replacements:{...replacements,bankCode:row.bank_code,lastFour:row.account_last_four}});
            await sequelize.query(`UPDATE settlement_account_change_requests SET status='SIMULATED_ACTIVATED',updated_at=NOW() WHERE id=:id`, {transaction,replacements});
            await sequelize.query(`INSERT INTO settlement_account_audit_events(request_id,actor_user_id,event_type) VALUES (:id,:userId,'MOCK_ACTIVATED')`, {transaction,replacements});
            return 'SIMULATED_ACTIVATED';
        });
        if (outcome === 'NOT_FOUND') return res.sendStatus(404);
        if (outcome === 'NOT_APPROVED') return res.sendStatus(409);
        return res.json({status:outcome, simulated:true, liveSettlementChanged:false});
    } catch (error) {
        if (error instanceof LegalRequirementError) return res.status(error.status).json({ code: error.code, message: error.message });
        return res.status(500).json({message:'Simulation failed; live settlement unchanged.'});
    }
});

// PAYVERIFY_TEST_ACTIVATION_ENDPOINT_V1
router.post('/merchant/requests/:id/activate-test', merchantOnly, rejectSuspendedSettlement, limiter, async (req, res) => {
    if (process.env.NODE_ENV !== 'development' ||
        process.env.SETTLEMENT_ACTIVATION_TEST_ENABLED !== 'true' ||
        process.env.DATABASE_URL ||
        process.env.DB_HOST !== '127.0.0.1' ||
        process.env.DB_NAME !== 'pv_unified_local_v2' ||
        !/^sk_test_[A-Za-z0-9]+$/.test(process.env.PAYSTACK_SECRET_KEY || '')) {
        return res.sendStatus(404);
    }
    const id = req.params.id;
    const password = req.body?.password;
    if (typeof id !== 'string' || !validId(id) || typeof password !== 'string' || !password || Buffer.byteLength(password, 'utf8') > 72 || req.body?.confirmTestActivation !== true) {
        return res.status(400).json({message: 'Password and explicit test activation confirmation required.'});
    }
    try {
        const merchant = await merchantFor(req);
        if (!merchant) return res.sendStatus(404);
        const userId = actor(req);
        await assertCurrentLegalAcknowledgments(userId);
        const { activateSettlementTest } = await import('../services/SettlementActivationService');
        const outcome = await activateSettlementTest(id, userId, password);
        return res.json({status: outcome.status, gatewayMode: 'test', liveSettlementChanged: false});
    } catch (error) {
        if (error instanceof LegalRequirementError) return res.status(error.status).json({code: error.code, message: error.message});
        return res.status(409).json({code: 'TEST_ACTIVATION_NOT_CONFIRMED', message: 'Test activation not confirmed. Check request status before any further action; do not retry provisioning.'});
    }
});

router.post('/merchant/requests/:id/activate-live', merchantOnly, rejectSuspendedSettlement, limiter, async (req, res) => {
    if (!liveActivationEnabled()) return res.sendStatus(404);
    const id = req.params.id;
    if (typeof id !== 'string' || !validId(id) || typeof req.body?.password !== 'string' ||
        !req.body.password || Buffer.byteLength(req.body.password, 'utf8') > 72 ||
        req.body.confirmLiveActivation !== true) return res.sendStatus(400);
    try {
        if (!await merchantFor(req)) return res.sendStatus(404);
        await activateSettlementLive(id, actor(req), req.body.password);
        return res.json({ status: 'ACTIVATED', gatewayMode: 'live' });
    } catch (error) {
        if (error instanceof LegalRequirementError) {
            return res.status(error.status).json({ code: error.code, message: error.message });
        }
        return res.status(409).json({
            code: 'LIVE_ACTIVATION_NOT_CONFIRMED',
            message: 'Check the request status before taking further action.'
        });
    }
});

router.post('/admin/activation-operations/:id/reconcile-live', adminOnly, limiter, async (req, res) => {
    if (!liveActivationEnabled()) return res.sendStatus(404);
    const id = req.params.id;
    if (typeof id !== 'string' || !validId(id) || req.body?.confirmReconciliation !== true ||
        (req.body.providerCode !== undefined && typeof req.body.providerCode !== 'string')) return res.sendStatus(400);
    try {
        await reconcileLiveActivation(id, actor(req), req.body.providerCode);
        return res.json({ status: 'ACTIVATED' });
    } catch {
        return res.status(409).json({ message: 'Provider confirmation or onboarding checks are incomplete.' });
    }
});

router.post('/admin/activation-operations/:id/cancel-live-reservation', adminOnly, limiter, async (req, res) => {
    if (!liveActivationEnabled()) return res.sendStatus(404);
    const id = req.params.id;
    if (typeof id !== 'string' || !validId(id) || req.body?.confirmCancellation !== true) return res.sendStatus(400);
    try {
        await cancelLiveReservation(id, actor(req));
        return res.json({ status: 'CANCELLED' });
    } catch {
        return res.status(409).json({ message: 'Only stale reservations that were never dispatched can be cancelled.' });
    }
});

// PAYVERIFY_RECONCILIATION_V1
router.get('/admin/activation-operations', adminOnly, async (_req, res) => {
    try {
        const rows = await sequelize.query(`
            SELECT o.request_id, o.merchant_id, o.status AS operation_status,
                   r.status AS request_status, r.account_last_four, o.gateway_mode,
                   (o.provider_subaccount_code IS NOT NULL) AS provider_reference_recorded,
                   o.created_at, o.updated_at
            FROM public.settlement_activation_operations o
            JOIN public.settlement_account_change_requests r
              ON r.id = o.request_id AND r.merchant_id = o.merchant_id
            WHERE o.gateway_mode = '${workflowMode()}'
              AND o.status IN ('RESERVED','DISPATCHED','RECONCILIATION_REQUIRED','PROVIDER_CONFIRMED')
            ORDER BY o.updated_at ASC LIMIT 100`, { type: QueryTypes.SELECT });
        return res.json(rows);
    } catch {
        return res.status(503).json({message: 'Activation recovery queue unavailable.'});
    }
});

router.post('/admin/activation-operations/:id/cancel-reservation', adminOnly, limiter, async (req, res) => {
    const id = req.params.id;
    if (typeof id !== 'string' || !validId(id) || req.body?.confirmCancellation !== true) {
        return res.status(400).json({message: 'Valid request ID and explicit cancellation required.'});
    }
    try {
        const adminId = actor(req);
        const { assertLocalActivationEnvironment } = await import('../services/SettlementActivationService');
        await sequelize.transaction(async transaction => {
            await assertLocalActivationEnvironment(transaction);
            const replacements = {id, adminId};
            const rows = await sequelize.query(`
                UPDATE public.settlement_activation_operations
                SET status = 'FAILED_NO_CREATION', updated_at = now()
                WHERE request_id = :id AND gateway_mode = 'test'
                  AND status = 'RESERVED'
                  AND provider_subaccount_code IS NULL AND provider_subaccount_id IS NULL
                  AND updated_at < now() - interval '5 minutes'
                RETURNING request_id`, {type: QueryTypes.SELECT, replacements, transaction});
            if (rows.length !== 1) throw new Error('Reservation not eligible.');
            const requests = await sequelize.query(`
                UPDATE public.settlement_account_change_requests
                SET status = 'ACTIVATION_FAILED', updated_at = now()
                WHERE id = :id AND status = 'ACTIVATION_PENDING'
                RETURNING id`, {type: QueryTypes.SELECT, replacements, transaction});
            if (requests.length !== 1) throw new Error('Request state conflict.');
            await sequelize.query(`INSERT INTO public.settlement_account_audit_events
                (request_id, actor_user_id, event_type)
                VALUES (:id, :adminId, 'TEST_RESERVATION_CANCELLED')`, {replacements, transaction});
        });
        return res.json({status: 'ACTIVATION_FAILED', providerCreationRetried: false});
    } catch {
        return res.status(409).json({message: 'Cancellation not confirmed. Only stale, undispatched test reservations may be cancelled.'});
    }
});

// PAYVERIFY_PROVIDER_RECOVERY_V1
router.post('/admin/activation-operations/:id/reconcile', adminOnly, limiter, async (req, res) => {
    const id = req.params.id;
    if (typeof id !== 'string' || !validId(id) || req.body?.confirmReconciliation !== true) {
        return res.status(400).json({message: 'Explicit reconciliation confirmation required.'});
    }
    try {
        const adminId = actor(req);
        const { assertLocalActivationEnvironment } = await import('../services/SettlementActivationService');
        await sequelize.transaction(async transaction => {
            await assertLocalActivationEnvironment(transaction);
            const replacements = {id, adminId};
            const rows: any[] = await sequelize.query(`
                SELECT o.*, r.encrypted_account, r.account_iv, r.account_auth_tag,
                       r.key_version, r.bank_code, r.account_last_four, r.ownership_type,
                       m.name AS business_name
                FROM public.settlement_activation_operations o
                JOIN public.settlement_account_change_requests r ON r.id=o.request_id AND r.merchant_id=o.merchant_id
                JOIN public.merchants m ON m.id=o.merchant_id
                JOIN public.users u ON u.id=m."userId"
                WHERE o.request_id=:id AND o.gateway_mode='test'
                  AND o.status='RECONCILIATION_REQUIRED' AND r.status='RECONCILIATION_REQUIRED'
                  AND o.provider_subaccount_code IS NOT NULL AND o.provider_subaccount_id IS NOT NULL
                  AND o.authorized_by=r.requested_by AND o.authorized_by=m."userId"
                  AND r.reviewed_by IS NOT NULL AND r.reviewed_by<>o.authorized_by
                  AND r.reviewed_at IS NOT NULL AND m.status='pending'
                  AND NULLIF(TRIM(m.paystack_subaccount_code),'') IS NULL AND m.paystack_subaccount_id IS NULL
                  AND u.email_verified_at IS NOT NULL AND u.role='merchant'
                  AND EXISTS (SELECT 1 FROM public.merchant_eligibility_attestations e
                    WHERE e.merchant_id=m.id AND e.user_id=u.id AND e.policy_version='1.0'
                    AND e.minimum_age=18 AND e.age_confirmed=true AND e.authorized_representative_confirmed=true)
                FOR UPDATE OF o,r,m,u`, {type: QueryTypes.SELECT, replacements, transaction});
            if (rows.length !== 1) throw new Error('Not eligible for recorded-reference recovery.');
            const row = rows[0];
            await assertCurrentLegalAcknowledgments(Number(row.authorized_by), transaction);
            const account = JSON.parse(encryption().decrypt({ciphertext:row.encrypted_account,iv:row.account_iv,authTag:row.account_auth_tag,keyVersion:row.key_version}, JSON.stringify(['account',String(row.merchant_id),id])).toString('utf8'));
            if (typeof account.accountNumber !== 'string' || !/^\d{10}$/.test(account.accountNumber) || account.accountNumber.slice(-4)!==row.account_last_four || account.bankCode!==row.bank_code || account.ownership!==row.ownership_type) throw new Error('Account integrity failure.');
            await verifyTestSettlementSubaccount(row.provider_subaccount_code, row.provider_subaccount_id, {
                accountNumber: account.accountNumber, accountName: account.accountName, bankCode: row.bank_code
            });
            await assertCurrentLegalAcknowledgments(Number(row.authorized_by), transaction);
            const operations = await sequelize.query(`UPDATE public.settlement_activation_operations SET status='COMMITTED',updated_at=now() WHERE request_id=:id AND status='RECONCILIATION_REQUIRED' AND gateway_mode='test' RETURNING request_id`, {type:QueryTypes.SELECT,replacements,transaction});
            const requests = await sequelize.query(`UPDATE public.settlement_account_change_requests SET status='SIMULATED_ACTIVATED',updated_at=now() WHERE id=:id AND status='RECONCILIATION_REQUIRED' RETURNING id`, {type:QueryTypes.SELECT,replacements,transaction});
            if (operations.length!==1 || requests.length!==1) throw new Error('Recovery conflict.');
            await sequelize.query(`INSERT INTO public.settlement_account_audit_events (request_id,actor_user_id,event_type) VALUES (:id,:adminId,'TEST_PROVIDER_RECONCILED')`, {replacements,transaction});
        });
        return res.json({status:'SIMULATED_ACTIVATED',providerCreationRetried:false,liveSettlementChanged:false});
    } catch {
        return res.status(409).json({message:'Recovery not confirmed. Keep the operation blocked; do not retry creation.'});
    }
});

// PAYVERIFY_INTERRUPTED_DISPATCH_V1
router.post('/admin/activation-operations/:id/flag-interrupted', adminOnly, limiter, async (req, res) => {
    const id = req.params.id;
    if (typeof id !== 'string' || !validId(id) || req.body?.confirmInterruption !== true) {
        return res.status(400).json({message: 'Explicit interruption confirmation required.'});
    }
    try {
        const adminId = actor(req);
        const { assertLocalActivationEnvironment } = await import('../services/SettlementActivationService');
        await sequelize.transaction(async transaction => {
            await assertLocalActivationEnvironment(transaction);
            const replacements = {id, adminId};
            const operations = await sequelize.query(`
                UPDATE public.settlement_activation_operations
                SET status='RECONCILIATION_REQUIRED', updated_at=now()
                WHERE request_id=:id AND gateway_mode='test'
                  AND status='DISPATCHED'
                  AND updated_at < now() - interval '5 minutes'
                RETURNING request_id`, {type:QueryTypes.SELECT,replacements,transaction});
            if (operations.length !== 1) throw new Error('Dispatch not eligible.');
            const requests = await sequelize.query(`
                UPDATE public.settlement_account_change_requests
                SET status='RECONCILIATION_REQUIRED', updated_at=now()
                WHERE id=:id AND status='ACTIVATION_PENDING'
                RETURNING id`, {type:QueryTypes.SELECT,replacements,transaction});
            if (requests.length !== 1) throw new Error('Request state conflict.');
            await sequelize.query(`INSERT INTO public.settlement_account_audit_events
                (request_id,actor_user_id,event_type)
                VALUES (:id,:adminId,'TEST_INTERRUPTED_DISPATCH_FLAGGED')`, {replacements,transaction});
        });
        return res.json({status:'RECONCILIATION_REQUIRED',providerCreationRetried:false,liveSettlementChanged:false});
    } catch {
        return res.status(409).json({message:'Interruption not confirmed. Only stale dispatched test operations qualify. Refresh the recovery queue.'});
    }
});

export default router;
