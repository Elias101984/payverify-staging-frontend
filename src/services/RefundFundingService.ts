import { QueryTypes, Transaction } from 'sequelize';
import { sequelize } from '../config/db';

export class RefundFundingError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string
  ) {
    super(message);
    this.name = 'RefundFundingError';
  }
}

type FundingSource = {
  id: string;
  verified_available_kobo: string;
  reserved_kobo: string;
};

type RefundRecord = {
  id: string;
  merchant_id: number;
  amount_kobo: string;
  status: string;
};

export async function reserveMerchantRefundFunding(
  transaction: Transaction,
  requestId: string,
  merchantId: number
): Promise<{ reservedKobo: string; allocationCount: number }> {

  const requests = await sequelize.query<RefundRecord>(`
    SELECT id::text,
           merchant_id,
           amount_kobo::text,
           status
    FROM refund_requests
    WHERE id = :requestId
      AND merchant_id = :merchantId
    FOR UPDATE
  `, {
    type: QueryTypes.SELECT,
    transaction,
    replacements: { requestId, merchantId }
  });

  if (requests.length !== 1 || requests[0].status !== 'requested') {
    throw new RefundFundingError(
      409,
      'Refund is not eligible for funding reservation'
    );
  }

  const amount = BigInt(requests[0].amount_kobo);

  if (amount <= 0n) {
    throw new RefundFundingError(409, 'Invalid refund amount');
  }

  const existing = await sequelize.query<{ id: string }>(`
    SELECT id::text
    FROM refund_funding_allocations
    WHERE refund_request_id = :requestId
    LIMIT 1
  `, {
    type: QueryTypes.SELECT,
    transaction,
    replacements: { requestId }
  });

  if (existing.length > 0) {
    throw new RefundFundingError(
      409,
      'Refund already has funding allocations'
    );
  }

  // Deterministic locking order reduces deadlock risk.
  // Verified funds must be provisioned by a separate trusted process.
  const sources = await sequelize.query<FundingSource>(`
    SELECT id::text,
           verified_available_kobo::text,
           reserved_kobo::text
    FROM merchant_refund_fund_sources
    WHERE merchant_id = :merchantId
      AND active = TRUE
      AND verified_at IS NOT NULL
      AND (expires_at IS NULL OR expires_at > NOW())
    ORDER BY id
    FOR UPDATE
  `, {
    type: QueryTypes.SELECT,
    transaction,
    replacements: { merchantId }
  });

  let available = 0n;

  for (const source of sources) {
    const remaining =
      BigInt(source.verified_available_kobo) -
      BigInt(source.reserved_kobo);

    if (remaining > 0n) {
      available += remaining;
    }
  }

  if (available < amount) {
    throw new RefundFundingError(
      409,
      'Insufficient verified merchant refund funding'
    );
  }

  let remaining = amount;
  let allocationCount = 0;

  for (const source of sources) {
    if (remaining === 0n) break;

    const capacity =
      BigInt(source.verified_available_kobo) -
      BigInt(source.reserved_kobo);

    if (capacity <= 0n) continue;

    const allocation = capacity < remaining
      ? capacity
      : remaining;

    const updated = await sequelize.query<{ id: string }>(`
      UPDATE merchant_refund_fund_sources
      SET reserved_kobo = reserved_kobo + CAST(:amount AS bigint),
          updated_at = NOW()
      WHERE id = :sourceId
        AND merchant_id = :merchantId
        AND active = TRUE
        AND verified_at IS NOT NULL
        AND (expires_at IS NULL OR expires_at > NOW())
        AND verified_available_kobo - reserved_kobo
            >= CAST(:amount AS bigint)
      RETURNING id::text
    `, {
      type: QueryTypes.SELECT,
      transaction,
      replacements: {
        amount: allocation.toString(),
        sourceId: source.id,
        merchantId
      }
    });

    if (updated.length !== 1) {
      throw new RefundFundingError(
        409,
        'Funding source changed during reservation'
      );
    }

    await sequelize.query(`
      INSERT INTO refund_funding_allocations (
        refund_request_id,
        merchant_id,
        fund_source_id,
        funding_type,
        amount_kobo,
        status
      )
      VALUES (
        :requestId,
        :merchantId,
        :sourceId,
        'merchant',
        CAST(:amount AS bigint),
        'reserved'
      )
    `, {
      transaction,
      replacements: {
        requestId,
        merchantId,
        sourceId: source.id,
        amount: allocation.toString()
      }
    });

    remaining -= allocation;
    allocationCount++;
  }

  if (remaining !== 0n || allocationCount === 0) {
    throw new RefundFundingError(
      409,
      'Incomplete refund funding reservation'
    );
  }

  return {
    reservedKobo: amount.toString(),
    allocationCount
  };
}
