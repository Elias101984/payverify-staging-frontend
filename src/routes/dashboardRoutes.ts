import express from 'express';
import {
    getDashboardOperations,
    getDashboardStats,
} from '../controllers/dashboardController';
import { verifyJwtMiddleware } from '../middlewares/authMiddleware';

import { getDashboardFinancials } from '../controllers/financialDashboardController';

const router = express.Router();

/**
 * @swagger
 * tags:
 *   name: Dashboard
 *   description: Dashboard statistics
 */

/**
 * @swagger
 * /api/dashboard:
 *   get:
 *     summary: Get dashboard statistics
 *     tags: [Dashboard]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Dashboard data
 *       401:
 *         description: Unauthorized
 *       500:
 *         description: Server error
 */
router.get('/dashboard', verifyJwtMiddleware, getDashboardStats);
router.get('/dashboard/operations', verifyJwtMiddleware, getDashboardOperations);

router.get('/dashboard/financials', verifyJwtMiddleware, getDashboardFinancials);

export default router;
