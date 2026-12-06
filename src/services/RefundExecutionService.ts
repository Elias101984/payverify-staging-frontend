import { QueryTypes } from 'sequelize';
import { sequelize } from '../config/db';

export class RefundExecutionError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string
  ) {
    super(message);
    this.name = 'RefundExecutionError';
  }
}

export type RefundExecutionClaim = {
  executionId: string;
  refundRequestId: string;
  merchantId: number;
  amountKobo: string;
  paymentReference: string;
  attemptCount: number;
};

type ClaimRow = {
  execution_id: string;
  refund_request_id: string;
  merchant_id: number;
  amount_kobo: string;
  payment_reference: string;
  attempt_count: number;
};

export async function claimRefundExecution(
  executionId: string
): Promise<RefundExecutionClaim> {
  if (!/^[1-9][0-9]*$/.test(executionId)) {
    throw new RefundExecutionError(400, 'Invalid execution ID');
  }

  if (
    process.env.NODE_ENV !== 'test' ||
    process.env.REFUND_EXECUTION_ENABLED !== 'false' ||
    process.env.DB_HOST !== '127.0.0.1' ||
    process.env.DB_NAME !== 'pv_refund_phase3c3_concurrency' ||
    Boolean(process.env.DATABASE_URL)
  ) {
    throw new RefundExecutionError(
      503,
      'Refund execution claim is restricted to the disposable local test database'
    );
  }

  return sequelize.transaction(async transaction => {
    const rows = await sequelize.query<ClaimRow>(
      `
      SELECT
        e.id::text AS execution_id,
        r.id::text AS refund_request_id,
        r.merchant_id,
        r.amount_kobo::text AS amount_kobo,
        c.paystack_reference AS payment_reference,
        e.attempt_count
      FROM refund_executions e
      JOIN refund_requests r
        ON r.id = e.refund_request_id
      JOIN paystack_charges c
        ON c.id = r.charge_id
       AND c.merchant_id = r.merchant_id
      WHERE e.id = :executionId
        AND e.state = 'reserved'
        AND r.status = 'approved'
      FOR UPDATE OF e, r
      `,
      {
        type: QueryTypes.SELECT,
        transaction,
        replacements: { executionId }
      }
    );

    if (rows.length !== 1) {
      throw new RefundExecutionError(
        409,
        'Refund execution is not eligible for claim'
      );
    }

    const row = rows[0];

    if (!row.payment_reference) {
      throw new RefundExecutionError(
        409,
        'Refund has no verified payment reference'
      );
    }

    const updated = await sequelize.query<{ id: string }>(
      `
      UPDATE refund_executions
      SET state = 'submitting',
          attempt_count = attempt_count + 1,
          updated_at = NOW()
      WHERE id = :executionId
        AND state = 'reserved'
      RETURNING id::text AS id
      `,
      {
        type: QueryTypes.SELECT,
        transaction,
        replacements: { executionId }
      }
    );

    if (updated.length !== 1) {
      throw new RefundExecutionError(
        409,
        'Refund execution claim conflict'
      );
    }

    const requestUpdates = await sequelize.query<{ id: string }>(
      `
      UPDATE refund_requests
      SET status = 'processing',
          updated_at = NOW()
      WHERE id = :requestId
        AND status = 'approved'
      RETURNING id::text AS id
      `,
      {
        type: QueryTypes.SELECT,
        transaction,
        replacements: { requestId: row.refund_request_id }
      }
    );

    if (requestUpdates.length !== 1) {
      throw new RefundExecutionError(
        409,
        'Refund request transition conflict'
      );
    }

    return {
      executionId: row.execution_id,
      refundRequestId: row.refund_request_id,
      merchantId: row.merchant_id,
      amountKobo: row.amount_kobo,
      paymentReference: row.payment_reference,
      attemptCount: row.attempt_count + 1
    };
  });
}

