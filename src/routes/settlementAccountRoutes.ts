import express, { Request, Response } from 'express';
import axios from 'axios';
import rateLimit from 'express-rate-limit';
import { getSettlementAccountLastFour } from '../services/SettlementAccountDisplayService';
import { Merchant } from '../models/Merchant';
import { verifyJwtMiddleware } from '../middlewares/authMiddleware';
import { authorizeRoles } from '../middlewares/roleMiddleware';
import { isBusinessAccountMatch, isTemporaryBankResolutionFailure, resolvePaystackBankAccount, settlementPaystackKey } from '../services/PaystackBankAccountService';

const router = express.Router();

router.use(verifyJwtMiddleware, authorizeRoles(['merchant']));

router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
});

async function getMerchant(req: Request) {
    const user = (req as any).user;
    const userId = Number(user?.id ?? user?.userId);

    if (!Number.isSafeInteger(userId) || userId <= 0) {
        return null;
    }

    const merchants = await Merchant.findAll({
        where: { userId },
        limit: 2
    });

    return merchants.length === 1 ? merchants[0] : null;
}

function paystackClient(key: string) {
    return axios.create({
        baseURL: 'https://api.paystack.co',
        timeout: 10000,
        maxRedirects: 0,
        headers: {
            Authorization: `Bearer ${key}`
        }
    });
}

function handleFailure(res: Response, error: unknown, unavailableMessage: string) {
    const status = axios.isAxiosError(error)
        ? error.response?.status
        : undefined;

    if (status === 429) {
        return res.status(429).json({
            message: 'Verification limit reached. Try again later.'
        });
    }

    if (status === 401 || status === 403) {
        return res.status(503).json({ message: 'Paystack rejected the server credentials. Contact support.' });
    }
    return res.status(502).json({ message: unavailableMessage });
}

function missingConfiguration(res: Response) {
    return res.status(503).json({
        message: process.env.NODE_ENV === 'development'
            ? 'Paystack bank lookup is not configured. Set up a Paystack test key on the local server.'
            : 'Paystack bank lookup is unavailable. Contact support.'
    });
}

const verificationLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req: Request) => {
        const user = (req as any).user;
        return `merchant:${user?.id ?? user?.userId ?? 'unknown'}`;
    },
    message: {
        message: 'Too many verification attempts. Try again in 15 minutes.'
    }
});

router.get('/', async (req: Request, res: Response) => {
    try {
        const merchant = await getMerchant(req);

        if (!merchant) {
            return res.status(404).json({
                message: 'A unique merchant profile was not found.'
            });
        }

        const accountLastFour = await getSettlementAccountLastFour(merchant);
        return res.json({
            businessName: merchant.name,
            bankName: merchant.bank_name,
            maskedAccountNumber: accountLastFour ? '******' + accountLastFour : null,
            settlementConfigured: Boolean(
                merchant.paystack_subaccount_code
            )
        });
    } catch {
        return res.status(500).json({
            message: 'Unable to load settlement account.'
        });
    }
});

let bankCache: {
    expires: number;
    banks: Array<{ name: string; code: string }>;
} | null = null;

router.get('/banks', async (_req: Request, res: Response) => {
    try {
        const key = settlementPaystackKey();
        if (!key) return missingConfiguration(res);

        if (bankCache && bankCache.expires > Date.now()) {
            return res.json(bankCache.banks);
        }

        const client = paystackClient(key);
        const byCode = new Map<string, { name: string; code: string }>();
        const cursors = new Set<string>();
        let next: string | undefined;
        do {
            const { data: page } = await client.get('/bank', {
                params: { country: 'nigeria', currency: 'NGN', perPage: 100, use_cursor: true, next }
            });
            if (page?.status !== true || !Array.isArray(page.data)) {
                throw new Error('Invalid bank response');
            }
            for (const bank of page.data) {
                if (bank?.active !== false && typeof bank?.name === 'string' && bank.name.trim() &&
                    typeof bank.code === 'string' && /^\d{2,10}$/.test(bank.code) && !byCode.has(bank.code)) {
                    byCode.set(bank.code, { name: bank.name.trim(), code: bank.code });
                }
            }
            const cursor = page.meta?.next;
            next = typeof cursor === 'string' && cursor && cursor !== 'null' ? cursor : undefined;
            if (next && (cursors.has(next) || cursors.size >= 20)) throw new Error('Invalid bank pagination');
            if (next) cursors.add(next);
        } while (next);
        const banks = [...byCode.values()].sort((a, b) => a.name.localeCompare(b.name));
        if (!banks.length) {
            throw new Error('Paystack returned no supported banks');
        }

        bankCache = {
            banks,
            expires: Date.now() + 60 * 60 * 1000
        };

        return res.json(banks);
    } catch (error) {
        return handleFailure(res, error, 'Unable to load the Paystack bank list. Try again.');
    }
});

router.post('/resolve', verificationLimiter,
    async (req: Request, res: Response) => {
        try {
            const merchant = await getMerchant(req);

            if (!merchant) {
                return res.status(404).json({
                    message: 'Merchant profile not found.'
                });
            }

            const { accountNumber, bankCode, ownership } = req.body ?? {};

            if (
                typeof accountNumber !== 'string' ||
                !/^\d{10}$/.test(accountNumber) ||
                typeof bankCode !== 'string' ||
                !/^\d{2,10}$/.test(bankCode) ||
                !['business', 'personal'].includes(ownership)
            ) {
                return res.status(400).json({
                    message: 'Invalid bank account details.'
                });
            }

            const key = settlementPaystackKey();
            if (!key) return missingConfiguration(res);

            const accountName = await resolvePaystackBankAccount(key, accountNumber, bankCode);
            if (!accountName) {
                throw new Error('Invalid account resolution response');
            }

            const businessNameMatch = isBusinessAccountMatch(ownership, accountName, merchant.name);

            return res.json({
                resolved: true,
                accountName,
                businessNameMatch,
                requiresOwnershipReview: !businessNameMatch,
                activationAllowed: false
            });
        } catch (error) {
            if (isTemporaryBankResolutionFailure(error)) {
                return res.status(503).json({ code: 'BANK_RESOLUTION_TEMPORARILY_UNAVAILABLE', message: 'Paystack bank verification is temporarily unavailable.' });
            }
            if (axios.isAxiosError(error) && [400, 404, 422].includes(error.response?.status ?? 0)) {
                return res.status(422).json({ message: 'Account could not be resolved. Check the bank and account number.' });
            }
            return handleFailure(res, error, 'Paystack account verification is temporarily unavailable. Try again.');
        }
    }
);

export default router;
