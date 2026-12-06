// src/controllers/authController.ts

import { Request, Response } from 'express';
import jwt, { Secret, SignOptions } from 'jsonwebtoken';
import type { StringValue } from 'ms';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import sgMail from '@sendgrid/mail';

import { sequelize } from '../config/db';
import { User } from '../models/User';
import SecureSessionService from '../services/SecureSessionService';
import { Merchant } from '../models/Merchant';
import { issueChallenge, consumeChallenge, codeHash, constantMatch, newCode, audit, alertLogin } from '../services/authSecurityService';
import { sendMail } from '../services/emailService';
import {
    MerchantOnboardingPolicy,
    validateMerchantEligibility
} from '../services/MerchantOnboardingPolicy';

/* =========================================================================
 * Helpers
 * ========================================================================= */



const getRegistrationOtpRecipient = (email: string): string => {
    const override = process.env.OTP_TEST_RECIPIENT?.trim();

    if (!override) return email;

    if (
        process.env.NODE_ENV !== 'development' ||
        process.env.PAYVERIFY_LOCAL_OTP_TEST !== 'true'
    ) {
        throw new Error('OTP test override prohibited');
    }

    return override;
};
const refreshCookie = 'pv_refresh';
const cookieOptions = () => ({ httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict' as const, path: '/api/auth' });
const setRefreshCookie = (res: Response, grant: { refreshToken: string; expiresAt: Date }) => {
    res.setHeader('Cache-Control', 'no-store');
    res.cookie(refreshCookie, grant.refreshToken, { ...cookieOptions(), expires: grant.expiresAt });
};
const clearRefreshCookie = (res: Response) => res.clearCookie(refreshCookie, cookieOptions());
const readRefreshCookie = (req: Request) => {
    const matches = (req.headers.cookie || '').split(';').map(x => x.trim()).filter(x => x.startsWith(refreshCookie + '='));
    return matches.length === 1 ? matches[0].slice(refreshCookie.length + 1) : undefined;
};

const strongPassword = (value: unknown): value is string =>
    typeof value === "string" && Array.from(value).length >= 15 && Buffer.byteLength(value, "utf8") <= 72;

const normalizeEmail = (value: unknown): string =>
    String(value ?? '')
        .trim()
        .toLowerCase();

const normalizeText = (value: unknown): string =>
    String(value ?? '').trim();

const getJwtSecret = (): Secret => {
    const secret = process.env.JWT_SECRET;

    if (!secret || secret.trim().length === 0) {
        throw new Error('JWT_SECRET is not configured');
    }

    return secret as Secret;
};

const signJWT = (
    payload: string | object | Buffer,
    expiresIn: StringValue | number = 600
): string => {
    const options: SignOptions = {
        expiresIn,
        algorithm: 'HS256',
    };

    return jwt.sign(
        payload,
        getJwtSecret(),
        options
    );
};

/* =========================================================================
 * Email helper
 * ========================================================================= */

async function sendEmail(
    to: string,
    subject: string,
    html: string
): Promise<boolean> {
    const key =
        process.env.SENDGRID_API_KEY;

    const from =
        process.env.NOTIFY_FROM_EMAIL;

    if (!key || !from) {
        console.warn(
            'Email not sent: email provider is not configured'
        );

        return false;
    }

    try {
        sgMail.setApiKey(key);

        await sgMail.send({
            to,
            from,
            subject,
            html,
        });

        return true;
    } catch (err: any) {
        console.error(
            'Email delivery failed:',
            err?.message ||
            'Unknown email provider error'
        );

        return false;
    }
}

/* =========================================================================
 * Password reset token helper
 * ========================================================================= */

const hashToken = (
    token: string
): string =>
    crypto
        .createHash('sha256')
        .update(token)
        .digest('hex');

/* =========================================================================
 * POST /api/auth/register
 *
 * Public merchant registration.
 *
 * SECURITY:
 * - Public callers cannot choose their role.
 * - All public registrations are MERCHANT accounts.
 * - No generated CAC fallback.
 * - No fake banking information.
 * - Email is normalized before lookup/storage.
 * - Registration occurs atomically in one DB transaction.
 * ========================================================================= */

export const register = async (
    req: Request,
    res: Response
) => {
    const eligibilityError =
        validateMerchantEligibility(req.body);

    if (eligibilityError) {
        return res.status(400).json({
            code: 'MERCHANT_ELIGIBILITY_REQUIRED',
            message: eligibilityError
        });
    }
    const transaction =
        await sequelize.transaction();

    let transactionFinished = false;

    try {
        const body = req.body;
        const { name, representative_name, email: rawEmail, password } = body;
        const phone = typeof body.phone === "string" ? body.phone.trim() : "";
        if (!/^\+[1-9]\d{7,14}$/.test(phone)) {
            await transaction.rollback();
            transactionFinished = true;
            return res.status(400).json({ message: "Enter a valid international phone number." });
        }
        const validName = (v: unknown): v is string =>
            typeof v === 'string' && v.trim().length >= 2 && v.trim().length <= 200 &&
            !/[<>\u0000-\u001f\u007f-\u009f]/u.test(v);
        if (!validName(name) || !validName(representative_name) ||
            typeof rawEmail !== 'string' || rawEmail.length > 254 ||
            !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(rawEmail.trim()) ||
            !strongPassword(password)) {
            await transaction.rollback();
            transactionFinished = true;
            return res.status(400).json({ code: 'INVALID_REGISTRATION', message: 'Provide valid business and representative names, email, and a password of at least 15 characters (maximum 72 UTF-8 bytes).' });
        }
        const email = normalizeEmail(rawEmail);
        const merchantName = name.trim();

        // ---------------------------------------------------------------------
        // Existing user
        // ---------------------------------------------------------------------

        const existingUser =
            await User.findOne({
                where: {
                    email,
                },
                transaction,
            });

        if (existingUser) {
            await transaction.rollback();

            transactionFinished =
                true;

            return res.status(409).json({
                message:
                    'User already exists',
            });
        }

        // ---------------------------------------------------------------------
        // Hash password
        // ---------------------------------------------------------------------

        const password_hash =
            await bcrypt.hash(
                password,
                10
            );

        // ---------------------------------------------------------------------
        // Create USER
        //
        // CRITICAL:
        // Never accept role from req.body on this public endpoint.
        // ---------------------------------------------------------------------

        const newUser =
            await User.create(
                {
                    email,
                    password_hash,

                    // Public registration
                    // always creates merchant.
                    role: 'merchant',
                },
                {
                    transaction,
                }
            );

        // ---------------------------------------------------------------------
        // Create MERCHANT
        // ---------------------------------------------------------------------

        const merchant =
            await Merchant.create(
                {
                    name:
                        merchantName,

                    representative_name: representative_name.trim(),
                    email,
                    phone,
                    cac_number: null,
                    tin_number: null,
                    bvn: null,
                    account_number: null,
                    bank_name: null,
                    status: 'pending',
                    userId:
                        newUser.id,
                },
                {
                    transaction,
                }
            );

        await sequelize.query(
            `INSERT INTO merchant_eligibility_attestations
             (merchant_id, user_id, policy_version, minimum_age, age_confirmed, authorized_representative_confirmed)
             VALUES (:merchantId, :userId, :version, 18, TRUE, TRUE)`,
            { replacements: { merchantId: merchant.id, userId: newUser.id, version: MerchantOnboardingPolicy.eligibilityVersion }, transaction }
        );
        await transaction.commit();

        transactionFinished = true;

        // Registration is NOT authentication. Email must be verified and admin must approve.
        try {
            const code = await issueChallenge(newUser.id, 'verify_email');
            await sendMail(getRegistrationOtpRecipient(email), 'Verify your PayVerify email',
                `<p>Your PayVerify verification code is <strong>${code}</strong>.</p><p>Expires in 10 minutes.</p>`);
        } catch {
            console.error('Registration verification email failed');
        }
        await audit(req, 'REGISTRATION_PENDING', newUser.id, {
            merchantId: merchant.id,
            ageEligibilityConfirmed: true,
            authorizedRepresentativeConfirmed: true,
            eligibilityVersion:
                MerchantOnboardingPolicy.eligibilityVersion
        });
        return res.status(201).json({ message: 'Registration received. Verify your email, then await admin approval.', requiresEmailVerification: true });
    } catch (err) {
        const failure = err as {
            name?: string;
            errors?: Array<{
                path?: string;
                type?: string;
                validatorKey?: string;
            }>;
            parent?: {
                code?: string;
                constraint?: string;
            };
        };

        console.error('Registration failed:', {
            name: failure?.name,
            fields: failure?.errors?.map(item => ({
                field: item.path,
                type: item.type,
                validator: item.validatorKey,
            })),
            databaseCode: failure?.parent?.code,
            constraint: failure?.parent?.constraint,
        });

        if (
            !transactionFinished
        ) {
            try {
                await transaction.rollback();
            } catch {
                // Avoid masking original error.
            }
        }
        if (failure?.name === 'SequelizeUniqueConstraintError') {
            const duplicateCAC =
                failure.errors?.some(item => item.path === 'cac_number') ||
                failure.parent?.constraint === 'merchants_cac_number_unique';

            return res.status(409).json({
                message: duplicateCAC
                    ? 'A business with this CAC/RC number is already registered. Please log in or contact support.'
                    : 'An account with these details already exists.',
            });
        }
        return res.status(500).json({
            message:
                'Server error during registration',
        });
    }
};

/* =========================================================================
 * POST /api/auth/login
 * ========================================================================= */

export const login = async (
    req: Request,
    res: Response
) => {
    try {
        const email =
            normalizeEmail(
                req.body?.email
            );

        const password =
            req.body?.password;

        if (
            !email ||
            !password
        ) {
            return res.status(400).json({
                message:
                    'Email and password are required',
            });
        }

        const user =
            await User.findOne({
                where: {
                    email,
                },
            });

        // Same response for unknown email and wrong password.
        if (!user) {
            void audit(req, 'LOGIN_FAILURE');
            return res.status(401).json({
                message:
                    'Invalid credentials',
            });
        }

        const validPassword =
            await bcrypt.compare(
                password,
                user.password_hash
            );

        if (!validPassword) {
            void audit(req, 'LOGIN_FAILURE', user.id);
            return res.status(401).json({
                message:
                    'Invalid credentials',
            });
        }

        const merchant =
            await Merchant.findOne({
                where: {
                    userId:
                        user.id,
                },
            });

        if (user.role === 'merchant' && !user.email_verified_at) {
            return res.status(403).json({ message: 'Email verification required', code: 'EMAIL_NOT_VERIFIED' });
        }
        // Approved status is required for LIVE payment operations, not for viewing onboarding status.
        const merchantName =
            merchant?.name ||
            'Merchant';

        // Phase 2B.4: Create a registered authentication session.
        getJwtSecret();

        const session = await SecureSessionService.create(
            user.id,
            user.auth_version || 0
        );

        const token =
            signJWT({
                sid: session.sessionId,
                id:
                    user.id,

                email:
                    user.email,

                name:
                    merchantName,

                role:
                    user.role,
                authVersion: user.auth_version || 0,
            });

        void alertLogin(
            req,
            user.id,
            user.email,
            user.role.toLowerCase() === 'admin'
                ? 'Admin'
                : (merchant?.name || 'Merchant')
        );
        setRefreshCookie(res, session);
        return res.json({
            message:
                'Login successful',

            token,
        });
    } catch (err) {
        console.error(
            'Login failed:',
            err instanceof Error
                ? err.message
                : 'Unknown login error'
        );

        return res.status(500).json({
            message:
                'Server error during login',
        });
    }
};

/* =========================================================================
 * GET /api/auth/me
 * ========================================================================= */

export const me = (
    req: Request,
    res: Response
) => {
    if (!req.user) {
        return res.status(401).json({
            message:
                'Unauthorized',
        });
    }

    return res.json(
        req.user
    );
};

/* =========================================================================
 * POST /api/auth/forgot-password
 *
 * Always returns the same response for existing/non-existing users.
 * ========================================================================= */

export const forgotPassword =
    async (
        req: Request,
        res: Response
    ) => {
        const email =
            normalizeEmail(
                req.body?.email
            );

        if (!email) {
            return res.status(400).json({
                message:
                    'Email is required',
            });
        }

        const genericResponse = {
            message:
                'If that email exists, a reset link has been sent.',
        };

        try {
            const user =
                await User.findOne({
                    where: {
                        email,
                    },
                });

            if (!user) {
                return res
                    .status(200)
                    .json(
                        genericResponse
                    );
            }

            const rawToken =
                crypto
                    .randomBytes(32)
                    .toString('hex');

            const resetOtp = newCode();
            user.reset_otp_hash = codeHash(user.id, 'reset_password', resetOtp);
            user.reset_otp_attempts = 0;
            user.resetTokenHash =
                hashToken(
                    rawToken
                );

            user.resetTokenExpires =
                new Date(
                    Date.now() +
                    10 *
                    60 *
                    1000
                );

            await user.save({
                validate: false,
            });

            const frontendUrl =
                process.env
                    .FRONTEND_URL ||
                'http://localhost:3000';

            const resetUrl =
                `${frontendUrl}/reset-password?token=${encodeURIComponent(
                    rawToken
                )}`;

            await sendEmail(
                email,
                'Reset your PayVerify password',
                `
                    <h2>Reset your password</h2>

                    <p>
                        We received a request to reset your PayVerify password.
                    </p>

                    <p>
                        <a href="${resetUrl}">
                            Click here to reset your password
                        </a>.
                        This link expires in 10 minutes.<br/>Your one-time code: <strong>${resetOtp}</strong>.
                    </p>

                    <p>
                        If you did not request this, you can safely ignore this email.
                    </p>
                `
            );

            return res
                .status(200)
                .json(
                    genericResponse
                );
        } catch (err) {
            console.error(
                'Password reset request failed:',
                err instanceof Error
                    ? err.message
                    : 'Unknown password reset error'
            );

            // Preserve account enumeration protection.
            return res
                .status(200)
                .json(
                    genericResponse
                );
        }
    };

/* =========================================================================
 * POST /api/auth/reset-password
 * ========================================================================= */

export const resetPassword =
    async (
        req: Request,
        res: Response
    ) => {
        const token =
            normalizeText(
                req.body?.token
            );

        const password =
            req.body?.password;
        const otp = String(req.body?.otp || '');

        if (
            !token ||
            !password
        ) {
            return res.status(400).json({
                message:
                    'Token and password are required',
            });
        }

        if (
            !strongPassword(password)
        ) {
            return res.status(400).json({
                message:
                    'Password must contain at least 15 characters and at most 72 UTF-8 bytes',
            });
        }

        try {
            const user = await sequelize.transaction(async transaction => {
                const account = await User.findOne({ where: { resetTokenHash: hashToken(token) }, transaction, lock: transaction.LOCK.UPDATE });
                if (!account || !account.resetTokenExpires || account.resetTokenExpires.getTime() <= Date.now() || (account.reset_otp_attempts || 0) >= 5) return null;
                account.reset_otp_attempts = (account.reset_otp_attempts || 0) + 1;
                if (!/^\d{6}$/.test(otp) || !account.reset_otp_hash || !constantMatch(account.reset_otp_hash, codeHash(account.id, 'reset_password', otp))) {
                    await account.save({ transaction, validate: false, hooks: false });
                    return null;
                }
                account.password_hash = await bcrypt.hash(password, 12);
                account.reset_otp_hash = null;
                account.reset_otp_attempts = 0;
                account.resetTokenHash = null;
                account.resetTokenExpires = null;
                account.auth_version = (account.auth_version || 0) + 1;
                await account.save({ transaction, hooks: false });
                await sequelize.query("UPDATE auth_sessions SET revoked_at = NOW(), revocation_reason = 'PASSWORD_CHANGED' WHERE user_id = :id AND revoked_at IS NULL", { replacements: { id: account.id }, transaction });
                await sequelize.query("UPDATE auth_refresh_tokens SET revoked_at = NOW() WHERE revoked_at IS NULL AND session_id IN (SELECT id FROM auth_sessions WHERE user_id = :id)", { replacements: { id: account.id }, transaction });
                return account;
            });
            if (!user) return res.status(400).json({ message: 'Reset challenge expired or invalid' });
            await audit(req, 'PASSWORD_RESET', user.id);
            void sendMail(user.email, 'PayVerify password changed', '<p>Your PayVerify password was reset. If this was not you, contact support immediately.</p>').catch(console.error);
            return res.status(200).json({
                message:
                    'Password has been reset successfully',
            });
        } catch (err) {
            console.error(
                'Password reset failed:',
                err instanceof Error
                    ? err.message
                    : 'Unknown password reset error'
            );

            return res.status(500).json({
                message:
                    'Failed to reset password',
            });
        }
    };

/* =========================================================================
 * POST /api/auth/change-password
 *
 * JWT protected by authRoutes.
 * ========================================================================= */

export const changePassword =
    async (
        req: Request,
        res: Response
    ) => {
        try {
            const authUser =
                req.user as
                | {
                    id?: number;
                }
                | undefined;

            if (!authUser?.id) {
                return res.status(401).json({
                    message:
                        'Unauthorized',
                });
            }

            const currentPassword =
                req.body
                    ?.currentPassword;

            const newPassword =
                req.body
                    ?.newPassword;

            if (
                !currentPassword ||
                !newPassword
            ) {
                return res.status(400).json({
                    message:
                        'Current and new passwords are required',
                });
            }

            if (
                !strongPassword(newPassword)
            ) {
                return res.status(400).json({
                    message:
                        'New password must contain at least 15 characters and at most 72 UTF-8 bytes',
                });
            }

            if (typeof currentPassword !== 'string' || Buffer.byteLength(currentPassword, 'utf8') > 72) return res.status(400).json({ message: 'Invalid current password' });
            const changed = await sequelize.transaction(async transaction => {
                const user = await User.findByPk(authUser.id, { transaction, lock: transaction.LOCK.UPDATE });
                if (!user || user.auth_version !== (authUser as { authVersion?: number }).authVersion || !(await bcrypt.compare(currentPassword, user.password_hash))) return false;
                user.password_hash = await bcrypt.hash(newPassword, 12);
                user.auth_version = (user.auth_version || 0) + 1;
                user.resetTokenHash = null;
                user.resetTokenExpires = null;
                user.reset_otp_hash = null;
                user.reset_otp_attempts = 0;
                await user.save({ transaction, hooks: false });
                await sequelize.query("UPDATE auth_sessions SET revoked_at = NOW(), revocation_reason = 'PASSWORD_CHANGED' WHERE user_id = :id AND revoked_at IS NULL", { replacements: { id: user.id }, transaction });
                await sequelize.query("UPDATE auth_refresh_tokens SET revoked_at = NOW() WHERE revoked_at IS NULL AND session_id IN (SELECT id FROM auth_sessions WHERE user_id = :id)", { replacements: { id: user.id }, transaction });
                return true;
            });
            if (!changed) return res.status(401).json({ message: 'Invalid credentials or expired session' });
            await audit(req, 'PASSWORD_CHANGED', authUser.id);
            return res.status(200).json({
                message:
                    'Password changed successfully',
            });
        } catch (err) {
            console.error(
                'Password change failed:',
                err instanceof Error
                    ? err.message
                    : 'Unknown password change error'
            );

            return res.status(500).json({
                message:
                    'Failed to change password',
            });
        }
    };
export const verifyRegistrationEmail = async (
    req: Request,
    res: Response
) => {
    try {
        const email = normalizeEmail(req.body?.email);
        const code = String(req.body?.otp || '').trim();

        if (!email || !/^\d{6}$/.test(code)) {
            return res.status(400).json({
                message: 'Enter your email and six-digit verification code.',
            });
        }

        const user = await User.findOne({ where: { email } });

        if (!user || user.email_verified_at) {
            return res.status(400).json({
                message: 'Invalid verification request. If already verified, please log in.',
            });
        }

        const merchant = await Merchant.findOne({
            where: { userId: user.id },
        });

        // Check signing configuration before consuming the code.
        getJwtSecret();

        const verified = await consumeChallenge(
            user.id,
            'verify_email',
            code
        );

        if (!verified) {
            return res.status(400).json({
                message: 'Invalid or expired verification code.',
            });
        }

        const sessionUser = {
            id: user.id,
            email: user.email,
            name: merchant?.name || 'Merchant',
            role: user.role,
        };

        // Email verification must not bypass session registration.
        const session = await SecureSessionService.create(
            user.id,
            user.auth_version || 0
        );

        const token = signJWT({
            ...sessionUser,
            sid: session.sessionId,
            authVersion: session.authVersion,
        });

        await audit(req, 'EMAIL_VERIFIED', user.id);
        void alertLogin(
            req,
            user.id,
            user.email,
            user.role.toLowerCase() === 'admin'
                ? 'Admin'
                : (merchant?.name || 'Merchant')
        );

        setRefreshCookie(res, session);
        return res.json({
            message: 'Email verified successfully.',
            token,
            user: sessionUser,
        });
    } catch (error) {
        console.error(
            'Email verification failed:',
            error instanceof Error ? error.message : 'Unknown error'
        );

        return res.status(500).json({
            message: 'Unable to verify email. Please try again.',
        });
    }
};


export const resendRegistrationOtp = async (
    req: Request,
    res: Response
) => {
    try {
        const email = normalizeEmail(req.body?.email);

        const user = await User.findOne({
            where: { email },
        });

        if (user && !user.email_verified_at) {
            const code = await issueChallenge(user.id, 'verify_email');

            await sendMail(
                getRegistrationOtpRecipient(user.email),
                'PayVerify verification code',
                `<p>Your new code: <strong>${code}</strong>.</p>
                 <p>Expires in 10 minutes.</p>`
            );
        }

        return res.json({
            message: 'If verification is pending, a new code has been sent.',
        });
    } catch (error) {
        console.error(
            'OTP resend failed:',
            error instanceof Error ? error.message : 'Unknown error'
        );

        return res.status(503).json({
            message: 'Unable to send verification code. Please try again later.',
        });
    }
};

/* =========================================================================
 * POST /api/auth/logout
 *
 * Revoke the authenticated session and its refresh tokens.
 * ========================================================================= */

export const logout = async (
    req: Request,
    res: Response
) => {
    res.setHeader('Cache-Control', 'no-store');

    const authUser = req.user as {
        id?: number;
        sid?: string;
    } | undefined;

    const userId = authUser?.id;
    const sessionId = authUser?.sid;

    if (
        typeof userId !== 'number' ||
        !Number.isSafeInteger(userId) ||
        userId <= 0 ||
        typeof sessionId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)
    ) {
        return res.status(401).json({
            message: 'Invalid or expired session.'
        });
    }

    try {
        const revoked = await SecureSessionService.revoke(
            sessionId,
            userId
        );

        if (!revoked) {
            return res.status(401).json({
                message: 'Invalid or expired session.'
            });
        }

        clearRefreshCookie(res);
        await audit(req, 'LOGOUT_SUCCESS', userId);

        return res.status(200).json({
            message: 'Logout successful'
        });

    } catch {
        console.error('Session revocation failed');

        return res.status(503).json({
            message: 'Unable to complete logout. Please retry.'
        });
    }
};



export const refreshSession = async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
        getJwtSecret();
        const result = await SecureSessionService.rotate(readRefreshCookie(req));
        if (result.status !== 'ROTATED') {
            clearRefreshCookie(res);
            return res.status(401).json({ message: 'Session expired. Please log in again.' });
        }
        const grant = result.grant;
        const user = await User.findByPk(grant.userId);
        if (!user || !(await SecureSessionService.isActive(grant.sessionId, grant.userId, grant.authVersion))) {
            clearRefreshCookie(res);
            return res.status(401).json({ message: 'Session expired.' });
        }
        const merchant = await Merchant.findOne({ where: { userId: user.id } });
        const identity = { id: user.id, email: user.email, role: user.role, name: merchant?.name || 'Merchant' };
        const token = signJWT({ ...identity, sid: grant.sessionId, authVersion: grant.authVersion });
        setRefreshCookie(res, grant);
        return res.json({ token, user: identity });
    } catch {
        return res.status(503).json({ message: 'Session refresh unavailable.' });
    }
};
