import { QueryTypes } from 'sequelize';
import { sequelize } from '../config/db';
import { PaymentIntent } from '../models/PaymentIntent';
import { PaystackService } from '../services/PaystackService';
import { SettlementReconciliationService } from '../services/SettlementReconciliationService';

export function startSettlementReconciliationJob(): void {
    const mode = process.env.SETTLEMENT_RECONCILIATION_MODE;
    if (!mode || mode === 'off') return;
    const expected = process.env.NODE_ENV === 'production' ? 'live' : 'test';
    if (mode !== expected || new PaystackService().getGatewayEnvironment() !== mode) {
        throw new Error('Settlement reconciliation mode must match this environment and Paystack key.');
    }

    const service = new SettlementReconciliationService();
    const run = async () => {
        try {
            const rows = await sequelize.query<{ id: number }>(`
                SELECT pi.id FROM payment_intents pi
                JOIN payment_commission_snapshots s ON s.payment_intent_id=pi.id
                    AND s.gateway_reference=pi.gateway_reference AND s.merchant_id=pi.merchant_id
                JOIN checkout_initializations c ON c.gateway_reference=s.gateway_reference
                WHERE pi.status='paid' AND c.gateway_environment=:mode
                    AND COALESCE(pi.settlement_status,'') NOT IN ('success','settled')
                    AND (pi.settlement_checked_at IS NULL OR pi.settlement_checked_at < NOW() - INTERVAL '5 minutes')
                ORDER BY pi.settlement_checked_at NULLS FIRST, pi.paid_at, pi.id LIMIT 10
            `, { type: QueryTypes.SELECT, replacements: { mode } });
            for (const { id } of rows) {
                const intent = await PaymentIntent.findByPk(id);
                if (!intent) continue;
                const attemptStarted = new Date();
                try {
                    await service.reconcile(intent);
                } catch {
                    console.warn('Settlement reconciliation will retry payment intent', id);
                    await sequelize.query(`
                        UPDATE payment_intents SET settlement_checked_at=:attemptStarted
                        WHERE id=:id AND COALESCE(settlement_status,'') NOT IN ('success','settled')
                            AND (settlement_checked_at IS NULL OR settlement_checked_at < :attemptStarted)
                    `, { replacements: { id, attemptStarted } });
                }
            }
        } catch {
            console.error('Settlement reconciliation batch failed. It will retry.');
        } finally {
            setTimeout(() => void run(), 5 * 60 * 1000).unref();
        }
    };
    void run();
}
