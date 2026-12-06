import { sequelize } from '../config/db';
import { QueryTypes } from 'sequelize';
import { RefundWorkflowError } from './RefundApprovalService';

export async function listMerchantRefundRequests(
  merchantIdInput: unknown,
  userIdInput: unknown
) {
  const merchantId = Number(merchantIdInput);
  const userId = Number(userIdInput);

  if (
    !Number.isSafeInteger(merchantId) ||
    merchantId <= 0 ||
    !Number.isSafeInteger(userId) ||
    userId <= 0
  ) {
    throw new RefundWorkflowError(400, 'Invalid identifier');
  }

  const membership = await sequelize.query<{ role: string }>(
    `SELECT role
     FROM merchant_refund_memberships
     WHERE merchant_id = :merchantId
       AND user_id = :userId
       AND active = TRUE`,
    {
      type: QueryTypes.SELECT,
      replacements: { merchantId, userId }
    }
  );

  if (!membership.length) {
    throw new RefundWorkflowError(
      403,
      'Not authorized to view merchant refunds'
    );
  }

  const refunds = await sequelize.query(
    `SELECT
       r.id AS "requestId",
       r.charge_id AS "chargeId",
       r.merchant_id AS "merchantId",
       r.amount_kobo AS "amountKobo",
       r.reason,
       r.status,
       r.requested_by AS "requestedBy",
       r.decided_by AS "decidedBy",
       r.created_at AS "createdAt",
       r.decided_at AS "decidedAt",
       e.state AS "executionState",
       e.attempt_count AS "attemptCount",
       c.paystack_reference AS "paymentReference"
     FROM refund_requests r
     JOIN paystack_charges c
       ON c.id = r.charge_id
      AND c.merchant_id = r.merchant_id
     LEFT JOIN refund_executions e
       ON e.refund_request_id = r.id
     WHERE r.merchant_id = :merchantId
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT 100`,
    {
      type: QueryTypes.SELECT,
      replacements: { merchantId }
    }
  );

  return {
    merchantId,
    role: membership[0].role,
    refunds
  };
}
