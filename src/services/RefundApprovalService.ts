import { sequelize } from '../config/db';
import { QueryTypes, Transaction } from 'sequelize';
import { reserveMerchantRefundFunding, RefundFundingError } from './RefundFundingService';

export { RefundFundingError };
export class RefundWorkflowError extends Error {
  constructor(public statusCode: number, message: string) { super(message); }
}
const fail = (code: number, message: string): never => { throw new RefundWorkflowError(code, message); };
const positiveId = (value: unknown): string => {
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
    return fail(400, 'Invalid identifier');
  }
  if (typeof value === 'number' && !Number.isSafeInteger(value)) {
    return fail(400, 'Invalid identifier');
  }
  const raw = String(value);
  if (!/^[1-9][0-9]*$/.test(raw)) return fail(400, 'Invalid identifier');
  const id = BigInt(raw);
  if (id > 9223372036854775807n) return fail(400, 'Identifier out of range');
  return id.toString();
};
const validAmount = (value: unknown): number => {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount) || amount <= 0) return fail(400, 'amountKobo must be a positive safe integer');
  return amount;
};
async function membership(t: Transaction, merchantId: number, userId: string, roles: string[]) {
  const rows = await sequelize.query<{ role: string }>(
    `SELECT role FROM merchant_refund_memberships WHERE merchant_id = :merchantId AND user_id = :userId AND active = TRUE`,
    { type: QueryTypes.SELECT, transaction: t, replacements: { merchantId, userId } });
  if (!rows.length || !roles.includes(rows[0].role)) fail(403, 'Not authorized for this merchant refund operation');
}
export async function requestRefund(input: { chargeId: unknown; userId: unknown; amountKobo: unknown; reason: unknown; idempotencyKey: unknown }) {
  const chargeId = positiveId(input.chargeId), userId = positiveId(input.userId), amountKobo = validAmount(input.amountKobo);
  const reason = String(input.reason || '').trim();
  const key = String(input.idempotencyKey || '');
  if (!reason || reason.length > 1000) fail(400, 'Reason must be 1Ã¢â‚¬â€œ1000 characters');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key)) fail(400, 'Valid UUID idempotency key required');
  return sequelize.transaction(async t => {
    const charges = await sequelize.query<{ id: string; merchant_id: number; amount_kobo: string }>(
      `SELECT id, merchant_id, amount_kobo FROM paystack_charges WHERE id=:chargeId FOR UPDATE`,
      { type: QueryTypes.SELECT, transaction: t, replacements: { chargeId } });
    if (!charges.length) fail(404, 'Verified charge not found');
    const merchantId = charges[0].merchant_id;
    await membership(t, merchantId, userId, ['owner', 'admin', 'staff']);
    const prior = await sequelize.query<{ id: string; amount_kobo: string; charge_id: string }>(
      `SELECT id, amount_kobo, charge_id, requested_by, reason FROM refund_requests WHERE merchant_id=:merchantId AND idempotency_key=:key`,
      { type: QueryTypes.SELECT, transaction: t, replacements: { merchantId, key } });
    if (prior.length) {
      if (String(prior[0].charge_id) !== chargeId || BigInt(prior[0].amount_kobo) !== BigInt(amountKobo) || String((prior[0] as any).requested_by) !== userId || (prior[0] as any).reason !== reason) fail(409, 'Idempotency key reused with different request');
      return { requestId: prior[0].id, replay: true };
    }
    const totals = await sequelize.query<{ reserved: string }>(
      `SELECT COALESCE(SUM(amount_kobo),0)::text AS reserved FROM refund_requests WHERE charge_id=:chargeId AND status IN ('requested','approved','processing','succeeded','review_required')`,
      { type: QueryTypes.SELECT, transaction: t, replacements: { chargeId } });
    if (BigInt(totals[0].reserved) + BigInt(amountKobo) > BigInt(charges[0].amount_kobo)) fail(409, 'Refund exceeds available charge balance');
    const created = await sequelize.query<{ id: string }>(
      `INSERT INTO refund_requests(charge_id,merchant_id,requested_by,amount_kobo,reason,idempotency_key) VALUES(:chargeId,:merchantId,:userId,:amountKobo,:reason,:key) RETURNING id::text AS id`,
      { type: QueryTypes.SELECT, transaction: t, replacements: { chargeId, merchantId, userId, amountKobo, reason, key } });
    await sequelize.query(`INSERT INTO refund_audit_events(refund_request_id,actor_user_id,event_type) VALUES(:requestId,:userId,'requested')`,
      { transaction: t, replacements: { requestId: created[0].id, userId } });
    return { requestId: created[0].id, replay: false };
  });
}
export async function decideRefund(input: { requestId: unknown; userId: unknown; decision: unknown }) {
  const requestId = positiveId(input.requestId), userId = positiveId(input.userId);
  const decision = String(input.decision);
  if (!['approve', 'reject'].includes(decision)) fail(400, 'Decision must be approve or reject');
  return sequelize.transaction(async t => {
    const requests = await sequelize.query<{ id: string; charge_id: string; merchant_id: number; requested_by: number; status: string }>(
      `SELECT id, charge_id, merchant_id, requested_by, status FROM refund_requests WHERE id=:requestId FOR UPDATE`,
      { type: QueryTypes.SELECT, transaction: t, replacements: { requestId } });
    if (!requests.length) fail(404, 'Refund request not found');
    const r = requests[0];
    await membership(t, r.merchant_id, userId, ['owner', 'admin']);
    if (String(r.requested_by) === userId) fail(403, 'Self approval or rejection is prohibited');
    if (r.status !== 'requested') fail(409, 'Refund request already decided');
    if (decision === 'approve') {
      await reserveMerchantRefundFunding(
        t,
        requestId,
        r.merchant_id
      );
    }

    const status = decision === 'approve' ? 'approved' : 'rejected';
    await sequelize.query(`UPDATE refund_requests SET status=:status,decided_by=:userId,decided_at=NOW(),updated_at=NOW() WHERE id=:requestId`,
      { transaction: t, replacements: { status, userId, requestId } });
    if (status === 'approved') {
      await sequelize.query(`INSERT INTO refund_executions(refund_request_id,state) VALUES(:requestId,'reserved')`,
        { transaction: t, replacements: { requestId } });
    }
    await sequelize.query(`INSERT INTO refund_audit_events(refund_request_id,actor_user_id,event_type) VALUES(:requestId,:userId,:status)`,
      { transaction: t, replacements: { requestId, userId, status } });
    return { requestId, status, gatewaySubmitted: false };
  });
}





