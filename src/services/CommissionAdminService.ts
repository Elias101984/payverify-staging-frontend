import { QueryTypes } from 'sequelize';
import { sequelize } from '../config/db';
import { User } from '../models/User';

type GlobalCommissionRow = {
    id: number;
    enabled: boolean;
    default_rate_bps: number;
    version: string | number;
    updated_at: Date;
};

export class CommissionAdminService {
    static async getSettings(): Promise<GlobalCommissionRow> {
        const rows = await sequelize.query<GlobalCommissionRow>(
            `SELECT id, enabled, default_rate_bps, version, updated_at
             FROM payverify_commission_settings
             WHERE id = 1`,
            { type: QueryTypes.SELECT }
        );

        if (rows.length !== 1) {
            throw new Error('Commission settings missing: migration required');
        }

        return rows[0];
    }

    static async setGlobalEnabled(
        adminId: number,
        enabled: boolean,
        defaultRateBps: number,
        expectedVersion: string | number,
        reason: string
    ): Promise<GlobalCommissionRow> {
        if (!Number.isSafeInteger(adminId) || adminId <= 0) {
            throw new Error('FORBIDDEN');
        }

        if (typeof enabled !== 'boolean') {
            throw new Error('Enabled must be a boolean');
        }

        if (!Number.isSafeInteger(defaultRateBps) || defaultRateBps < 1 || defaultRateBps >= 10000) {
            throw new Error('INVALID_RATE');
        }
        if (!/^[1-9]\d*$/.test(String(expectedVersion))) {
            throw new Error('INVALID_VERSION');
        }
        const cleanReason = String(reason || '').trim();

        if (cleanReason.length < 10 || cleanReason.length > 500) {
            throw new Error('Reason must contain 10 to 500 characters');
        }

        return sequelize.transaction(async transaction => {
            const admin = await User.findByPk(adminId, {
                transaction,
                lock: transaction.LOCK.SHARE
            });

            if (!admin || admin.role !== 'admin') {
                throw new Error('FORBIDDEN');
            }

            const rows = await sequelize.query<GlobalCommissionRow>(
                `SELECT id, enabled, default_rate_bps, version, updated_at
                 FROM payverify_commission_settings
                 WHERE id = 1
                 FOR UPDATE`,
                {
                    type: QueryTypes.SELECT,
                    transaction
                }
            );

            if (rows.length !== 1) {
                throw new Error('Commission settings missing: migration required');
            }

            const previous = rows[0];

            if (String(previous.version) !== String(expectedVersion)) {
                throw new Error('POLICY_VERSION_CONFLICT');
            }

            if (previous.enabled === enabled && Number(previous.default_rate_bps) === defaultRateBps) {
                return previous;
            }

            const updated = await sequelize.query<GlobalCommissionRow>(
                `UPDATE payverify_commission_settings
                 SET enabled = $1,
                     default_rate_bps = $2,
                     version = version + 1,
                     updated_at = NOW()
                 WHERE id = 1
                 RETURNING id, enabled, default_rate_bps,
                           version, updated_at`,
                {
                    bind: [enabled, defaultRateBps],
                    type: QueryTypes.SELECT,
                    transaction
                }
            );

            await sequelize.query(
                `INSERT INTO commission_policy_audit_events
                    (actor_user_id, merchant_id, action,
                     previous_value, new_value, reason)
                 VALUES
                    ($1, NULL, $2, $3::jsonb, $4::jsonb, $5)`,
                {
                    bind: [
                        adminId,
                        'GLOBAL_COMMISSION_POLICY_UPDATE',
                        JSON.stringify({
                            enabled: previous.enabled,
                            defaultRateBps: previous.default_rate_bps,
                            version: previous.version
                        }),
                        JSON.stringify({
                            enabled: updated[0].enabled,
                            defaultRateBps: updated[0].default_rate_bps,
                            version: updated[0].version
                        }),
                        cleanReason
                    ],
                    transaction
                }
            );

            return updated[0];
        });
    }
}
