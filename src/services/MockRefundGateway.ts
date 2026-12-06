export type MockRefundScenario =
  | 'accepted'
  | 'rejected'
  | 'timeout'
  | 'duplicate';

export type MockRefundRequest = {
  refundRequestId: string;
  transactionReference: string;
  amountKobo: string;
};

export type MockRefundResult = {
  outcome: 'accepted' | 'rejected' | 'unknown';
  gatewayRefundId?: string;
  reason?: string;
};

export class MockRefundGateway {
  private readonly submitted = new Set<string>();

  async submit(
    request: MockRefundRequest,
    scenario: MockRefundScenario
  ): Promise<MockRefundResult> {
    if (
      !/^[1-9][0-9]*$/.test(request.refundRequestId) ||
      !/^[1-9][0-9]*$/.test(request.amountKobo) ||
      !request.transactionReference.trim()
    ) {
      throw new Error('Invalid mock refund request');
    }

    if (this.submitted.has(request.refundRequestId)) {
      return {
        outcome: 'unknown',
        reason: 'Duplicate submission blocked'
      };
    }

    this.submitted.add(request.refundRequestId);

    switch (scenario) {
      case 'accepted':
        return {
          outcome: 'accepted',
          gatewayRefundId: `mock-refund-${request.refundRequestId}`
        };

      case 'rejected':
        return {
          outcome: 'rejected',
          reason: 'Mock gateway rejected refund'
        };

      case 'timeout':
        return {
          outcome: 'unknown',
          reason: 'Mock gateway timeout'
        };

      case 'duplicate':
        return {
          outcome: 'unknown',
          reason: 'Mock duplicate request'
        };
    }
  }
}
