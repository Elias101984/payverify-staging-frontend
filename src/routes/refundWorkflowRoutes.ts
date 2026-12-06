import { Router, Request, Response } from 'express';
import { verifyJwtMiddleware } from '../middlewares/authMiddleware';
import { decideRefund, requestRefund, RefundWorkflowError } from '../services/RefundApprovalService';
import { RefundFundingError } from '../services/RefundFundingService';

import { listMerchantRefundRequests } from '../services/RefundWorkflowReadService';

const router = Router();
// Deliberately never enable in production. Separate gateway execution remains unimplemented.
router.use((_req, res, next) => {
  if (process.env.NODE_ENV === 'production' ||
      process.env.REFUND_WORKFLOW_LOCAL_ENABLED !== 'true' ||
      process.env.DB_HOST !== '127.0.0.1' ||
      process.env.DB_NAME !== 'pv_refund_commission_disposable' ||
      !!process.env.DATABASE_URL ||
      process.env.REFUND_EXECUTION_ENABLED !== 'false') {
    return res.status(503).json({ code: 'REFUND_WORKFLOW_DISABLED' });
  }
  next();
});
router.use(verifyJwtMiddleware);
const handle = (fn: (req: Request) => Promise<unknown>) => async (req: Request, res: Response) => {
  try { return res.status(200).json(await fn(req)); }
  catch (error: any) {
    if ((error instanceof RefundWorkflowError || error instanceof RefundFundingError)) return res.status(error.statusCode).json({ message: error.message });
    console.error('[refundWorkflow] failed', error);
    return res.status(500).json({ message: 'Refund workflow failed' });
  }
};
router.post('/charges/:chargeId/refund-requests', handle(req => requestRefund({
  chargeId: req.params.chargeId, userId: (req as any).user?.id,
  amountKobo: req.body?.amountKobo, reason: req.body?.reason,
  idempotencyKey: req.headers['idempotency-key']
})));
router.post('/refund-requests/:requestId/decision', handle(req => decideRefund({
  requestId: req.params.requestId, userId: (req as any).user?.id, decision: req.body?.decision
})));
router.get('/merchants/:merchantId/refund-requests', handle(req =>
  listMerchantRefundRequests(
    req.params.merchantId,
    (req as any).user?.id
  )
));
export default router;


