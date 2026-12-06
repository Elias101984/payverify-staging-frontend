import { QueryTypes, Transaction } from 'sequelize';
import { sequelize } from '../config/db';

type Allocation = { id: string; fund_source_id: string | null; funding_type: string; amount_kobo: string; status: string; merchant_id: number };

/** Must run inside the same transaction as the authoritative refund terminal transition. */
export async function finalizeRefundFunding(
  transaction: Transaction,
  requestId: string,
  merchantId: number,
  amountKobo: string,
  outcome: 'succeeded' | 'failed'
): Promise<void> {
  const allocations = await sequelize.query<Allocation>(`
    SELECT id::text, fund_source_id::text, funding_type,
           amount_kobo::text, status, merchant_id
    FROM refund_funding_allocations
    WHERE refund_request_id = :requestId
    ORDER BY id FOR UPDATE
  `, { type: QueryTypes.SELECT, transaction, replacements: { requestId } });
  if (!allocations.length) throw new Error('Refund funding allocations missing; reconcile manually');
  if (allocations.some(a => a.status !== 'reserved' || a.merchant_id !== merchantId ||
      a.funding_type !== 'merchant' || !a.fund_source_id)) {
    throw new Error('Refund funding allocation state/type mismatch; reconcile manually');
  }
  const total = allocations.reduce((n, a) => n + BigInt(a.amount_kobo), 0n);
  if (total !== BigInt(amountKobo)) throw new Error('Refund funding total mismatch; reconcile manually');

  // Lock sources deterministically to avoid a partial commit or concurrent double debit.
  const sourceIds = [...new Set(allocations.map(a => a.fund_source_id!))].sort((a,b) =>
    BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0);
  for (const sourceId of sourceIds) {
    const source = await sequelize.query<{ id: string }>(`
      SELECT id::text FROM merchant_refund_fund_sources
      WHERE id = :sourceId AND merchant_id = :merchantId FOR UPDATE
    `, { type: QueryTypes.SELECT, transaction, replacements: { sourceId, merchantId } });
    if (source.length !== 1) throw new Error('Refund funding source missing; reconcile manually');
  }
  for (const allocation of allocations) {
    const amount = allocation.amount_kobo;
    const sourceUpdate = await sequelize.query<{ id: string }>(`
      UPDATE merchant_refund_fund_sources
      SET reserved_kobo = reserved_kobo - CAST(:amount AS bigint),
          verified_available_kobo = verified_available_kobo -
            CASE WHEN :isSuccess = 'yes' THEN CAST(:amount AS bigint) ELSE 0 END,
          updated_at = NOW()
      WHERE id = :sourceId AND merchant_id = :merchantId
        AND reserved_kobo >= CAST(:amount AS bigint)
        AND verified_available_kobo >= CAST(:amount AS bigint)
      RETURNING id::text
    `, { type: QueryTypes.SELECT, transaction,
      replacements: { amount, sourceId: allocation.fund_source_id, merchantId,
        isSuccess: outcome === 'succeeded' ? 'yes' : 'no' } });
    if (sourceUpdate.length !== 1) throw new Error('Refund funding balance conflict; reconcile manually');
    const changed = await sequelize.query<{ id: string }>(`
      UPDATE refund_funding_allocations
      SET status = :status, updated_at = NOW()
      WHERE id = :id AND status = 'reserved' RETURNING id::text
    `, { type: QueryTypes.SELECT, transaction,
      replacements: { id: allocation.id, status: outcome === 'succeeded' ? 'committed' : 'released' } });
    if (changed.length !== 1) throw new Error('Refund funding allocation transition conflict');
  }
}
