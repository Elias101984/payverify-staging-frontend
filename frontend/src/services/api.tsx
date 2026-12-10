// frontend/src/services/api.tsx

import axios from 'axios';

// =============================================================================
// MAIN PAYVERIFY API BASE URL
// =============================================================================
//
// Production:
//   VITE_API_BASE_URL=https://payverifyv1.onrender.com
//
// Local development fallback:
//   http://localhost:5000/api
//
// Do not add another /api to individual helpers.
// =============================================================================

const API_BASE_URL =
    import.meta.env.VITE_API_BASE_URL ||
    'http://localhost:5000/api';

export const AUTH_API_BASE_URL = import.meta.env.PROD && window.location.hostname === 'payverify-staging-frontend.vercel.app'
    ? '/api'
    : API_BASE_URL;

console.log('PayVerify API base URL:', API_BASE_URL);

export const api = axios.create({
    baseURL: API_BASE_URL,
    withCredentials: true,
    headers: {
        'Content-Type': 'application/json',
    },
    timeout:
        Number(
            import.meta.env.VITE_HTTP_TIMEOUT_MS
        ) || 15000,
});

// =============================================================================
// REQUEST INTERCEPTOR
// Attach JWT token when present.
// =============================================================================

let accessToken: string | null = null;
let refreshFlight: Promise<any> | null = null;
export const getAccessToken = () => accessToken;
export const setAccessToken = (token: string | null) => { accessToken = token; };
const authTransport = axios.create({ baseURL: AUTH_API_BASE_URL, withCredentials: true, timeout: 15000 });
export const refreshAccess = () => {
    if (!refreshFlight) {
        const run = async () => {
            const response = await authTransport.post('/auth/refresh');
            accessToken = response.data.token;
            window.dispatchEvent(new CustomEvent('pv:session', { detail: response.data }));
            return response.data;
        };
        refreshFlight = (navigator.locks ? navigator.locks.request('pv-auth-refresh', run) : run()).finally(() => { refreshFlight = null; });
    }
    return refreshFlight;
};
api.interceptors.request.use(async (config) => {
    const path = config.url || '';
    if (path.startsWith('/auth/')) config.baseURL = AUTH_API_BASE_URL;
    if (/^\/bank(?:\/|$)/.test(path) || /^\/auth\/(login|login\/verify-code|register|verify-email|forgot-password|reset-password|resend-email-otp)$/.test(path)) return config;
    if (accessToken) {
        const payload = JSON.parse(atob(accessToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
        if (payload.exp * 1000 <= Date.now() + 30000) await refreshAccess();
        config.headers.set('Authorization', `Bearer ${accessToken}`);
    }
    return config;
});

// =============================================================================
// PURCHASE ORDERS
// =============================================================================

export const fetchPurchaseOrderById = (
    purchaseOrderId: number | string
) =>
    api.get(
        `/purchase-orders/${purchaseOrderId}`
    );

// =============================================================================
// RESPONSE INTERCEPTOR
// Clear expired authentication state on 401 responses.
// =============================================================================

api.interceptors.response.use(response => response, error => {
    const path = error.config?.url || '';
    if (error.response?.status === 401 && !/^\/bank(?:\/|$)/.test(path) && !/^\/auth\/(login|login\/verify-code|register|verify-email|forgot-password|reset-password|resend-email-otp)$/.test(path)) {
        accessToken = null;
        window.dispatchEvent(new Event('pv:session-ended'));
    }
    return Promise.reject(error);
});

// =============================================================================
// AUTH TYPES
// =============================================================================

export interface LoginRequest {
    email: string;
    password: string;
    captchaToken: string;
}

export interface RegisterUserRequest {
    ageEligibilityConfirmed?: boolean;
    authorizedRepresentativeConfirmed?: boolean;
    eligibilityVersion?: string;
    name: string;
    email: string;
    password: string;

    representative_name?: string;
    phone?: string;
    cac_number?: string;
    tin_number?: string;
    bvn?: string;

    account_number?: string;
    bank_name?: string;

    qr_code?: string;

    captchaToken: string;
}

// =============================================================================
// AUTH
// =============================================================================

export const loginUser = (
    data: LoginRequest
) =>
    api.post(
        '/auth/login',
        data
    );

export const verifyLoginCode = (challengeToken: string, code: string) =>
    api.post('/auth/login/verify-code', { challengeToken, code });

export const registerUser = (
    data: RegisterUserRequest
) =>
    api.post(
        '/auth/register',
        data
    );

// =============================================================================
// MERCHANT
// =============================================================================

export const registerMerchant = (
    data: {
        name: string;
        cac_number: string;
        tin_number: string;
        bvn: string;
        bank_name: string;
        account_number: string;
        email: string;
    }
) =>
    api.post(
        '/merchants',
        data
    );

// =============================================================================
// PASSWORD RESET
// =============================================================================

export const requestPasswordReset = (
    email: string
) =>
    api.post(
        '/auth/forgot-password',
        {
            email,
        }
    );

export const resetPassword = (
    token: string,
    password: string,
    otp: string
) =>
    api.post(
        '/auth/reset-password',
        {
            token,
            password,
            otp,
        }
    );

// =============================================================================
// TRANSACTIONS / ANALYTICS / DASHBOARD
// =============================================================================

export const fetchTransactions = (
    params?: {
        limit?: number;
        offset?: number;
    }
) =>
    api.get(
        '/transactions',
        {
            params,
        }
    );

export const createTransaction = (
    data: {
        merchantId?: number;
        amount: number;
        status:
        | 'pending'
        | 'completed'
        | 'failed';
    }
) =>
    api.post(
        '/transactions',
        data
    );

export const fetchAllTransactionsAdmin = (
    params?: {
        limit?: number;
        offset?: number;
    }
) =>
    api.get(
        '/transactions/admin',
        {
            params,
        }
    );

export const fetchTransactionsByMerchantIdAdmin = (
    merchantId: number,
    params?: {
        limit?: number;
        offset?: number;
    }
) =>
    api.get(
        `/transactions/admin/${merchantId}`,
        {
            params,
        }
    );

export const fetchTransactionsSummary = (
    params?: {
        interval?:
        | 'day'
        | 'week'
        | 'month'
        | 'year';

        dateFrom?: string;
        dateTo?: string;
        merchantId?: number;
    }
) =>
    api.get(
        '/analytics/transactions/summary',
        {
            params,
        }
    );

export const fetchDashboardStats = () =>
    api.get(
        '/dashboard'
    );

// =============================================================================
// REFUNDS / DISPUTES / FRAUD
// =============================================================================

export const getRefunds = (
    transactionId: number
) =>
    api.get(
        `/transactions/${transactionId}/refunds`
    );

export const createRefund = (
    transactionId: number,
    payload: {
        amount: number;
        reason?: string;
    }
) =>
    api.post(
        `/transactions/${transactionId}/refunds`,
        payload
    );

export const getDisputes = (
    transactionId: number
) =>
    api.get(
        `/transactions/${transactionId}/disputes`
    );

export const getFraudBreakdown = () =>
    api.get(
        '/analytics/fraud-breakdown'
    );


// =============================================================================
// SECURE REFUND WORKFLOW — LOCAL TESTING ONLY
// =============================================================================

export type WorkflowRefundRequest = {
    requestId: string;
    chargeId: string;
    merchantId: number;
    amountKobo: string | number;
    reason: string;
    status: string;
    requestedBy: number;
    decidedBy: number | null;
    createdAt: string;
    decidedAt: string | null;
    executionState: string | null;
    attemptCount: number | null;
    paymentReference: string;
};

export type WorkflowRefundListResponse = {
    merchantId: number;
    role: string;
    refunds: WorkflowRefundRequest[];
};

export const listWorkflowRefundRequests = (merchantId: number) =>
    api.get<WorkflowRefundListResponse>(
        `/refund-workflow/merchants/${merchantId}/refund-requests`
    );

export const submitWorkflowRefundRequest = (
    chargeId: string | number,
    payload: {
        amountKobo: number;
        reason: string;
        idempotencyKey: string;
    }
) =>
    api.post(
        `/refund-workflow/charges/${chargeId}/refund-requests`,
        {
            amountKobo: payload.amountKobo,
            reason: payload.reason,
        },
        {
            headers: {
                'Idempotency-Key': payload.idempotencyKey,
            },
        }
    );

export const decideWorkflowRefundRequest = (
    requestId: string | number,
    decision: 'approve' | 'reject'
) =>
    api.post(
        `/refund-workflow/refund-requests/${requestId}/decision`,
        { decision }
    );

export default api;
