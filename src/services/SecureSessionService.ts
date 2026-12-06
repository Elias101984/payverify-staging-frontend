import crypto from 'crypto';
import { QueryTypes, Transaction } from 'sequelize';
import { sequelize } from '../config/db';


export const ACCESS_TOKEN_SECONDS = 600;

type SessionGrant = {
    sessionId: string;
    userId: number;
    authVersion: number;
    refreshToken: string;
    expiresAt: Date;
};

type RotationResult =
    | { status: 'ROTATED'; grant: SessionGrant }
    | { status: 'INVALID' | 'EXPIRED' | 'REUSED' };

function generateToken(): string {
    return crypto.randomBytes(32).toString('hex');
}

function hashToken(token: string): string {
    return crypto.createHash('sha256')
        .update(token)
        .digest('hex');
}

function validToken(token: unknown): token is string {
    return typeof token === 'string'
        && /^[0-9a-f]{64}$/.test(token);
}

function validSessionId(value: string): boolean {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

async function revokeLocked(
    sessionId: string,
    reason: string,
    transaction: Transaction
): Promise<void> {
    await sequelize.query(`
        UPDATE auth_sessions
        SET revoked_at = NOW(),
            revocation_reason = :reason
        WHERE id = :sessionId
          AND revoked_at IS NULL
    `, {
        replacements: { sessionId, reason },
        transaction
    });

    await sequelize.query(`
        UPDATE auth_refresh_tokens
        SET revoked_at = NOW()
        WHERE session_id = :sessionId
          AND revoked_at IS NULL
    `, {
        replacements: { sessionId },
        transaction
    });
}

export class SecureSessionService {

    static async create(
        userId: number,
        expectedAuthVersion: number
    ): Promise<SessionGrant> {

        if (!Number.isSafeInteger(userId) || userId <= 0) {
            throw new Error('Invalid session user');
        }

        return sequelize.transaction(async transaction => {

            const users = await sequelize.query<any>(`
                SELECT id, auth_version, role, email_verified_at
                FROM users
                WHERE id = :userId
                FOR UPDATE
            `, {
                replacements: { userId },
                type: QueryTypes.SELECT,
                transaction
            });

            const user = users[0];

            if (
                !user ||
                user.auth_version !== expectedAuthVersion ||
                (user.role === 'merchant' && !user.email_verified_at)
            ) {
                throw new Error('Session authorization failed');
            }

            const sessionId = crypto.randomUUID();
            const tokenId = crypto.randomUUID();
            const refreshToken = generateToken();

            const sessions = await sequelize.query<any>(`
                INSERT INTO auth_sessions (
                    id, user_id, auth_version, expires_at
                )
                VALUES (
                    :sessionId, :userId, :authVersion,
                    NOW() + INTERVAL '24 hours'
                )
                RETURNING expires_at
            `, {
                replacements: {
                    sessionId,
                    userId,
                    authVersion: user.auth_version
                },
                type: QueryTypes.SELECT,
                transaction
            });

            const expiresAt = new Date(sessions[0].expires_at);

            await sequelize.query(`
                INSERT INTO auth_refresh_tokens (
                    id, session_id, token_hash, expires_at
                )
                VALUES (
                    :tokenId, :sessionId, :tokenHash, :expiresAt
                )
            `, {
                replacements: {
                    tokenId,
                    sessionId,
                    tokenHash: hashToken(refreshToken),
                    expiresAt
                },
                transaction
            });

            return {
                sessionId,
                userId,
                authVersion: user.auth_version,
                refreshToken,
                expiresAt
            };
        });
    }

    static async rotate(
        presentedToken: unknown
    ): Promise<RotationResult> {

        if (!validToken(presentedToken)) {
            return { status: 'INVALID' };
        }

        const tokenHash = hashToken(presentedToken);

        return sequelize.transaction(async transaction => {

            const matches = await sequelize.query<any>(`
                SELECT t.session_id, s.user_id
                FROM auth_refresh_tokens t
                JOIN auth_sessions s ON s.id = t.session_id
                WHERE t.token_hash = :tokenHash
            `, {
                replacements: { tokenHash },
                type: QueryTypes.SELECT,
                transaction
            });

            if (!matches.length) {
                return { status: 'INVALID' };
            }

            const { session_id: sessionId, user_id: userId } =
                matches[0];

            // Consistent lock order: user, session, token.
            const users = await sequelize.query<any>(`
                SELECT id, auth_version, role, email_verified_at
                FROM users
                WHERE id = :userId
                FOR UPDATE
            `, {
                replacements: { userId },
                type: QueryTypes.SELECT,
                transaction
            });

            const sessions = await sequelize.query<any>(`
                SELECT *,
                    expires_at <= clock_timestamp() AS expired
                FROM auth_sessions
                WHERE id = :sessionId
                FOR UPDATE
            `, {
                replacements: { sessionId },
                type: QueryTypes.SELECT,
                transaction
            });

            const tokens = await sequelize.query<any>(`
                SELECT *,
                    expires_at <= clock_timestamp() AS expired
                FROM auth_refresh_tokens
                WHERE token_hash = :tokenHash
                  AND session_id = :sessionId
                FOR UPDATE
            `, {
                replacements: { tokenHash, sessionId },
                type: QueryTypes.SELECT,
                transaction
            });

            const user = users[0];
            const session = sessions[0];
            const token = tokens[0];

            if (!user || !session || !token) {
                return { status: 'INVALID' };
            }

            if (session.revoked_at) {
                return { status: 'INVALID' };
            }

            if (
                session.auth_version !== user.auth_version ||
                (user.role === 'merchant' && !user.email_verified_at)
            ) {
                await revokeLocked(
                    sessionId,
                    'AUTH_VERSION_OR_STATUS_CHANGED',
                    transaction
                );

                return { status: 'INVALID' };
            }

            if (session.expired || token.expired) {
                return { status: 'EXPIRED' };
            }

            if (token.consumed_at || token.revoked_at) {

                await revokeLocked(
                    sessionId,
                    'REFRESH_TOKEN_REUSE',
                    transaction
                );

                // Return normally so revocation is committed.
                return { status: 'REUSED' };
            }

            const refreshToken = generateToken();
            const nextTokenId = crypto.randomUUID();

            await sequelize.query(`
                UPDATE auth_refresh_tokens
                SET consumed_at = clock_timestamp()
                WHERE id = :tokenId
            `, {
                replacements: { tokenId: token.id },
                transaction
            });

            await sequelize.query(`
                INSERT INTO auth_refresh_tokens (
                    id, session_id, token_hash,
                    expires_at, parent_token_id
                )
                VALUES (
                    :nextTokenId, :sessionId, :nextHash,
                    :expiresAt, :parentId
                )
            `, {
                replacements: {
                    nextTokenId,
                    sessionId,
                    nextHash: hashToken(refreshToken),
                    expiresAt: session.expires_at,
                    parentId: token.id
                },
                transaction
            });

            await sequelize.query(`
                UPDATE auth_sessions
                SET last_seen_at = clock_timestamp()
                WHERE id = :sessionId
            `, {
                replacements: { sessionId },
                transaction
            });

            return {
                status: 'ROTATED',
                grant: {
                    sessionId,
                    userId,
                    authVersion: user.auth_version,
                    refreshToken,
                    expiresAt: new Date(session.expires_at)
                }
            };
        });
    }

    static async isActive(
        sessionId: string,
        userId: number,
        authVersion: number
    ): Promise<boolean> {

        if (!validSessionId(sessionId)) {
            return false;
        }

        const rows = await sequelize.query<any>(`
            SELECT s.id
            FROM auth_sessions s
            JOIN users u ON u.id = s.user_id
            WHERE s.id = :sessionId
              AND s.user_id = :userId
              AND s.auth_version = :authVersion
              AND u.auth_version = s.auth_version
              AND s.revoked_at IS NULL
              AND s.expires_at > clock_timestamp()
              AND (
                  u.role <> 'merchant'
                  OR u.email_verified_at IS NOT NULL
              )
        `, {
            replacements: {
                sessionId,
                userId,
                authVersion
            },
            type: QueryTypes.SELECT
        });

        return rows.length === 1;
    }

    static async revoke(
        sessionId: string,
        userId: number
    ): Promise<boolean> {

        if (!validSessionId(sessionId)) {
            return false;
        }

        return sequelize.transaction(async transaction => {

            await sequelize.query(`
                SELECT id FROM users
                WHERE id = :userId
                FOR UPDATE
            `, {
                replacements: { userId },
                transaction
            });

            const rows = await sequelize.query<any>(`
                SELECT id
                FROM auth_sessions
                WHERE id = :sessionId
                  AND user_id = :userId
                FOR UPDATE
            `, {
                replacements: { sessionId, userId },
                type: QueryTypes.SELECT,
                transaction
            });

            if (!rows.length) {
                return false;
            }

            await revokeLocked(
                sessionId,
                'USER_LOGOUT',
                transaction
            );

            return true;
        });
    }
}

export default SecureSessionService;