import { QueryTypes } from 'sequelize';
import { sequelize } from '../config/db';
import { User } from '../models/User';

type PolicyMode = 'default' | 'override' | 'pilot';

type MerchantPolicyRow = {
    merchant_id: number;
    override_rate_bps: number | null;
    override_approved: boolean;
    zero_fee_pilot_approved: boolean;
    approved_by: number | null;
    approved_at: Date | null;
    version: string | number;
};

export class MerchantCommissionAdminService {
    static async requireAdmin(adminId: number): Promise<void> {
        if (!Number.isSafeInteger(adminId) || adminId <= 0) {
            throw new Error('FORBIDDEN');
        }

        const user = await User.findByPk(adminId);

        if (!user || user.role !== 'admin') {
            throw new Error('FORBIDDEN');
        }
    }

    static async getPolicy(
        adminId: number,
        merchantId: number
    ) {
        await this.requireAdmin(adminId);

        if (!Number.isSafeInteger(merchantId) || merchantId <= 0) {
            throw new Error('INVALID_MERCHANT');
        }

        const merchants = await sequelize.query<{ id: number }>(
            'SELECT id FROM merchants WHERE id = $1',
            {
                bind: [merchantId],
                type: QueryTypes.SELECT
            }
        );

        if (!merchants.length) {
            throw new Error('MERCHANT_NOT_FOUND');
        }

        const rows = await sequelize.query<MerchantPolicyRow>(
            `SELECT merchant_id, override_rate_bps,
                    override_approved, zero_fee_pilot_approved,
                    approved_by, approved_at, version
             FROM merchant_commission_policies
             WHERE merchant_id = $1`,
            {
                bind: [merchantId],
                type: QueryTypes.SELECT
            }
        );

        return rows[0] || {
            merchant_id: merchantId,
            override_rate_bps: null,
            override_approved: false,
            zero_fee_pilot_approved: false,
            approved_by: null,
            approved_at: null,
            version: null
        };
    }

    static async setPolicy(
        adminId: number,
        merchantId: number,
        mode: PolicyMode,
        rateBps: number | null,
        reason: string, expectedVersion: string | number | null
    ) {
        if (!Number.isSafeInteger(merchantId) || merchantId <= 0) {
            throw new Error('INVALID_MERCHANT');
        }

        if (!['default', 'override', 'pilot'].includes(mode)) {
            throw new Error('INVALID_MODE');
        }

        if (
            mode === 'override' &&
            (!Number.isSafeInteger(rateBps) ||
             rateBps === null ||
             rateBps < 100 ||
             rateBps >= 10000)
        ) {
            throw new Error('INVALID_RATE');
        }

        if (mode !== 'override' && rateBps !== null) {
            throw new Error('INVALID_RATE');
        }

        const cleanReason = String(reason || '').trim();

        if (cleanReason.length < 10 || cleanReason.length > 500) {
            throw new Error('INVALID_REASON');
        }

        return sequelize.transaction(async transaction => {
            const admin = await User.findByPk(adminId, {
                transaction,
                lock: transaction.LOCK.SHARE
            });

            if (!admin || admin.role !== 'admin') {
                throw new Error('FORBIDDEN');
            }

            // Lock merchant before changing its policy.
            const merchants = await sequelize.query<{ id: number }>(
                'SELECT id FROM merchants WHERE id = $1 FOR UPDATE',
                {
                    bind: [merchantId],
                    type: QueryTypes.SELECT,
                    transaction
                }
            );

            if (!merchants.length) {
                throw new Error('MERCHANT_NOT_FOUND');
            }

            const previousRows = await sequelize.query<MerchantPolicyRow>(
                `SELECT merchant_id, override_rate_bps,
                        override_approved, zero_fee_pilot_approved,
                        approved_by, approved_at, version
                 FROM merchant_commission_policies
                 WHERE merchant_id = $1 FOR UPDATE`,
                {
                    bind: [merchantId],
                    type: QueryTypes.SELECT,
                    transaction
                }
            );

            const previous = previousRows[0] || null;

            if (
                (previous === null && expectedVersion !== null) ||
                (previous !== null &&
                    (expectedVersion === null ||
                     String(previous.version) !== String(expectedVersion)))
            ) {
                throw new Error('POLICY_VERSION_CONFLICT');
            }

            const override = mode === 'override';
            const pilot = mode === 'pilot';
            const desiredRate = override ? rateBps : null;

            if (
                previous &&
                previous.override_rate_bps === desiredRate &&
                previous.override_approved === override &&
                previous.zero_fee_pilot_approved === pilot
            ) {
                return previous;
            }

            const rows = await sequelize.query<MerchantPolicyRow>(
                `INSERT INTO merchant_commission_policies
                    (merchant_id, override_rate_bps,
                     override_approved, zero_fee_pilot_approved,
                     approved_by, approved_at, version, updated_at)
                 VALUES
                    ($1, $2, $3, $4, $5, NOW(), 1, NOW())
                 ON CONFLICT (merchant_id)
                 DO UPDATE SET
                    override_rate_bps = EXCLUDED.override_rate_bps,
                    override_approved = EXCLUDED.override_approved,
                    zero_fee_pilot_approved =
                        EXCLUDED.zero_fee_pilot_approved,
                    approved_by = EXCLUDED.approved_by,
                    approved_at = EXCLUDED.approved_at,
                    version = merchant_commission_policies.version + 1,
                    updated_at = NOW()
                 RETURNING merchant_id, override_rate_bps,
                           override_approved, zero_fee_pilot_approved,
                           approved_by, approved_at, version`,
                {
                    bind: [
                        merchantId,
                        desiredRate,
                        override,
                        pilot,
                        adminId
                    ],
                    type: QueryTypes.SELECT,
                    transaction
                }
            );

            await sequelize.query(
                `INSERT INTO commission_policy_audit_events
                    (actor_user_id, merchant_id, action,
                     previous_value, new_value, reason)
                 VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6)`,
                {
                    bind: [
                        adminId,
                        merchantId,
                        'MERCHANT_COMMISSION_POLICY_UPDATED',
                        previous ? JSON.stringify(previous) : null,
                        JSON.stringify(rows[0]),
                        cleanReason
                    ],
                    transaction
                }
            );

            return rows[0];
        });
    }

    static async getAudit(
        adminId: number,
        limit: number
    ) {
        await this.requireAdmin(adminId);

        if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
            throw new Error('INVALID_LIMIT');
        }

        return sequelize.query(
            `SELECT id, actor_user_id, merchant_id, action,
                    previous_value, new_value, reason, created_at
             FROM commission_policy_audit_events
             ORDER BY id DESC
             LIMIT $1`,
            {
                bind: [limit],
                type: QueryTypes.SELECT
            }
        );
    }
}
