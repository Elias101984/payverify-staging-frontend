import { finalizeRefundFunding } from '../services/RefundFundingFinalizationService';
import crypto from 'crypto';
import { Request, Response } from 'express';
import { QueryTypes } from 'sequelize';

import { PaymentReconciliationService } from '../services/PaymentReconciliationService';
import { SettlementReconciliationService } from '../services/SettlementReconciliationService';
import { sequelize } from '../config/db';
import Transaction from '../models/Transaction';

type PaystackWebhookEvent = {
    event?: string;
    data?: Record<string, any> & {
        reference?: string;
        metadata?: { invoiceId?: string | number };
    };
};

export class PaystackWebhookController {
    private readonly reconciliation = new PaymentReconciliationService();
    // NEW: After Paystack confirms the charge, immediately check whether the
    // transaction has appeared in a merchant subaccount settlement batch.
    private readonly settlement = new SettlementReconciliationService();

    private verifySignature(rawBody: Buffer, signature: string): boolean {
        const secret = String(process.env.PAYSTACK_SECRET_KEY || '');
        if (!secret) throw new Error('PAYSTACK_SECRET_KEY is not configured');
        const expected = crypto.createHmac('sha512', secret)
            .update(rawBody).digest('hex');
        const expectedBuffer = Buffer.from(expected, 'utf8');
        const receivedBuffer = Buffer.from(signature, 'utf8');
        return expectedBuffer.length === receivedBuffer.length &&
            crypto.timingSafeEqual(expectedBuffer, receivedBuffer);
    }

    private eventReference(data: Record<string, any> = {}): string {
        return String(
            data.reference ||
            data.transaction_reference ||
            data.merchant_transaction_reference ||
            data.transaction?.reference ||
            ''
        ).trim();
    }

    private amountInNaira(value: unknown): number {
        const amountKobo = Number(value || 0);
        return Number.isFinite(amountKobo) ? amountKobo / 100 : 0;
    }

    private async recordRefund(eventName: string, data: Record<string, any>): Promise<void> {
        const reference = this.eventReference(data);
        if (!reference) return;

        const transaction = await Transaction.findOne({ where: { reference } });
        if (!transaction) return;

        const status = eventName === 'refund.processed'
            ? 'succeeded'
            : eventName === 'refund.failed'
                ? 'failed'
                : 'pending';
        const amount = this.amountInNaira(
            data.amount ?? data.refund_amount ?? data.transaction?.amount
        );

        const updated = await sequelize.query(
            `
            UPDATE refunds
            SET status = :status,
                amount = CASE WHEN :amount > 0 THEN :amount ELSE amount END,
                processed_at = CASE WHEN :status IN ('succeeded','failed') THEN NOW() ELSE processed_at END,
                updated_at = NOW()
            WHERE id = (
                SELECT id FROM refunds
                WHERE transaction_id = :transactionId
                ORDER BY created_at DESC
                LIMIT 1
            )
            RETURNING id
            `,
            {
                type: QueryTypes.SELECT,
                replacements: { status, amount, transactionId: transaction.id },
            }
        ) as any[];

        if (!updated.length) {
            await sequelize.query(
                `
                INSERT INTO refunds (transaction_id, amount, reason, status, processed_at)
                VALUES (
                    :transactionId,
                    :amount,
                    'Recorded from Paystack webhook',
                    :status,
                    CASE WHEN :status IN ('succeeded','failed') THEN NOW() ELSE NULL END
                )
                `,
                {
                    type: QueryTypes.INSERT,
                    replacements: {
                        transactionId: transaction.id,
                        amount: amount || Number(transaction.amount),
                        status,
                    },
                }
            );
        }
    }

    private async recordModernRefund(eventName: string, data: Record<string, any>): Promise<boolean> {
        if (eventName !== 'refund.processed' && eventName !== 'refund.failed') return false;
        const gatewayId = String(data.id ?? '').trim();
        const reference = this.eventReference(data);
        const amount = Number(data.amount);
        if (!gatewayId || !reference || !Number.isSafeInteger(amount) || amount <= 0) return false;
        const outcome: 'succeeded' | 'failed' = eventName === 'refund.processed' ? 'succeeded' : 'failed';
        return sequelize.transaction(async transaction => {
            const rows = await sequelize.query<{
                request_id: string; merchant_id: number; amount_kobo: string;
                request_status: string; execution_state: string;
            }>(`
                SELECT r.id::text AS request_id, r.merchant_id,
                       r.amount_kobo::text AS amount_kobo,
                       r.status AS request_status, e.state AS execution_state
                FROM refund_executions e
                JOIN refund_requests r ON r.id = e.refund_request_id
                JOIN paystack_charges c ON c.id = r.charge_id AND c.merchant_id = r.merchant_id
                WHERE e.gateway_refund_id = :gatewayId
                  AND c.paystack_reference = :reference
                  AND r.amount_kobo = CAST(:amount AS bigint)
                FOR UPDATE OF e, r
            `, { type: QueryTypes.SELECT, transaction,
                 replacements: { gatewayId, reference, amount } });
            if (rows.length !== 1) return false;
            const r = rows[0];
            if (r.request_status === outcome && r.execution_state === outcome) return true;
            if (['succeeded', 'failed'].includes(r.request_status) ||
                ['succeeded', 'failed'].includes(r.execution_state)) return false;
            if (r.request_status !== 'processing' ||
                !['pending', 'submitting'].includes(r.execution_state)) return false;
            await finalizeRefundFunding(transaction, r.request_id, r.merchant_id, r.amount_kobo, outcome);
            const executions = await sequelize.query<{ id: string }>(`
                UPDATE refund_executions SET state = :outcome, updated_at = NOW()
                WHERE refund_request_id = :requestId AND gateway_refund_id = :gatewayId
                  AND state IN ('pending', 'submitting') RETURNING id::text
            `, { type: QueryTypes.SELECT, transaction,
                 replacements: { outcome, requestId: r.request_id, gatewayId } });
            const requests = await sequelize.query<{ id: string }>(`
                UPDATE refund_requests SET status = :outcome, updated_at = NOW()
                WHERE id = :requestId AND status = 'processing' RETURNING id::text
            `, { type: QueryTypes.SELECT, transaction,
                 replacements: { outcome, requestId: r.request_id } });
            if (executions.length !== 1 || requests.length !== 1) throw new Error('Refund terminal transition conflict');
            await sequelize.query(`
                INSERT INTO refund_audit_events (refund_request_id, actor_user_id, event_type, event_key, details)
                VALUES (:requestId, NULL, :eventType, :eventKey, CAST(:details AS jsonb))
                ON CONFLICT (event_key) DO NOTHING
            `, { transaction, replacements: {
                requestId: r.request_id, eventType: eventName,
                eventKey: `paystack-refund:${gatewayId}:${outcome}`,
                details: JSON.stringify({ gatewayRefundId: gatewayId, paymentReference: reference, amountKobo: amount })
            } });
            return true;
        });
    }
    private async recordDispute(eventName: string, data: Record<string, any>): Promise<void> {
        const reference = this.eventReference(data);
        if (!reference) return;

        const transaction = await Transaction.findOne({ where: { reference } });
        if (!transaction) return;

        const resolution = String(data.resolution || '').toLowerCase();
        const status = eventName === 'charge.dispute.resolve'
            ? resolution.includes('won')
                ? 'won'
                : resolution.includes('lost') || resolution === 'merchant-accepted'
                    ? 'lost'
                    : 'canceled'
            : 'open';
        const amount = this.amountInNaira(
            data.refund_amount ?? data.amount ?? data.transaction?.amount
        ) || Number(transaction.amount);
        const reasonCode = String(
            data.category || data.reason_code || data.reason || 'paystack-dispute'
        ).slice(0, 120);

        const existing = await sequelize.query(
            `
            SELECT id
            FROM disputes
            WHERE transaction_id = :transactionId
              AND status = 'open'
            ORDER BY opened_at DESC
            LIMIT 1
            `,
            {
                type: QueryTypes.SELECT,
                replacements: { transactionId: transaction.id },
            }
        ) as Array<{ id: number }>;

        if (existing.length) {
            await sequelize.query(
                `
                UPDATE disputes
                SET status = :status,
                    amount = :amount,
                    reason_code = :reasonCode,
                    closed_at = CASE WHEN :status <> 'open' THEN NOW() ELSE closed_at END,
                    updated_at = NOW()
                WHERE id = :id
                `,
                {
                    type: QueryTypes.UPDATE,
                    replacements: { id: existing[0].id, status, amount, reasonCode },
                }
            );
            return;
        }

        if (status === 'open') {
            await sequelize.query(
                `
                INSERT INTO disputes (transaction_id, amount, reason_code, status)
                VALUES (:transactionId, :amount, :reasonCode, 'open')
                `,
                {
                    type: QueryTypes.INSERT,
                    replacements: { transactionId: transaction.id, amount, reasonCode },
                }
            );
        }
    }

    async handleWebhook(req: Request, res: Response): Promise<Response> {
        try {
            if (!Buffer.isBuffer(req.body)) return res.sendStatus(400);
            const header = req.headers['x-paystack-signature'];
            const signature = Array.isArray(header) ? header[0] : header;
            if (!signature || !this.verifySignature(req.body, signature)) {
                return res.sendStatus(401);
            }

            let event: PaystackWebhookEvent;
            try {
                event = JSON.parse(req.body.toString('utf8'));
            } catch {
                return res.sendStatus(400);
            }

            const eventName = String(event.event || '');
            const eventData = event.data || {};

            if (eventName.startsWith('refund.')) {
                const localRefundTest =
                    process.env.NODE_ENV === 'test' &&
                    process.env.REFUND_WORKFLOW_LOCAL_ENABLED === 'true' &&
                    process.env.REFUND_EXECUTION_ENABLED === 'false' &&
                    process.env.DB_HOST === '127.0.0.1' &&
                    process.env.DB_NAME === 'pv_refund_commission_disposable' &&
                    !process.env.DATABASE_URL;

                if (localRefundTest &&
                    ['refund.processed', 'refund.failed'].includes(eventName)) {
                    const matched = await this.recordModernRefund(eventName, eventData);
                    return res.sendStatus(matched ? 200 : 422);
                }

                await this.recordRefund(eventName, eventData);
                return res.sendStatus(200);
            }

            if (eventName.startsWith('charge.dispute.')) {
                await this.recordDispute(eventName, eventData);
                return res.sendStatus(200);
            }

            if (eventName !== 'charge.success') return res.sendStatus(200);
            const reference = String(event.data?.reference || '').trim();
            const invoiceId = Number(event.data?.metadata?.invoiceId);
            if (!reference || !Number.isInteger(invoiceId) || invoiceId <= 0) {
                console.warn('Paystack charge.success missing invoice/reference');
                return res.sendStatus(200);
            }

            const result = await this.reconciliation.reconcileInvoice(invoiceId, reference);

            if (!result.paid) {
                console.warn(`Payment not yet verified as successful: ${reference}`);
                return res.sendStatus(200);
            }

            // Payment confirmation and settlement are independent.
            // Settlement API failures must not reverse verified payments.
            try {
                await this.settlement.reconcile(result.intent);
            } catch (settlementError) {
                console.error(
                    "Settlement reconciliation deferred:",
                    settlementError instanceof Error
                        ? settlementError.message
                        : "Unknown settlement error"
                );
            }

            console.info(`Payment verified and reconciled: ${reference}`);
            return res.sendStatus(200);
        } catch (error) {
            console.error('Paystack webhook processing error:',
                error instanceof Error ? error.message : 'Unknown error');
            return res.sendStatus(500);
        }
    }
}
