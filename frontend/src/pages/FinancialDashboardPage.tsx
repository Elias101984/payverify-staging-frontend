import '../../src/PayVerifyGlass.css';
import './FinancialDashboardPage.css';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../services/api';

type Money = number | string | null;

type FinancialRow = {
    id: string;
    reference: string | null;
    purchaseOrderId?: number | null;
    merchantName: string;
    grossKobo: Money;
    commissionKobo: Money;
    merchantAllocationKobo: Money;
    gatewayFeeKobo: Money;
    netMerchantAllocationKobo: Money;
    feeBearer: string | null;
    settlementAmountKobo: Money;
    settlementStatus: string;
    settlementDate?: string | null;
    paidAt: string | null;
};

type FinancialData = {
    scope: string;
    summary: {
        paidTransactions: number;
        grossKobo: Money;
        recordedCommissionKobo: Money;
        recordedGatewayFeeKobo: Money;
        recordedNetMerchantAllocationKobo: Money;
        recordedMerchantAllocationKobo: Money;
        missingCommissionSnapshots: number;
        missingGatewayFees: number;
        settledTransactions: number;
        pendingSettlements: number;
        unverifiedSettlements: number;
    };
    transactions: FinancialRow[];
    pagination: { page: number; totalPages: number };
};

const money = (value: Money | undefined) => {
    if (value === null || value === undefined) {
        return 'Unavailable';
    }

    const amount = Number(value);

    if (!Number.isSafeInteger(amount)) {
        return 'Unavailable';
    }

    return new Intl.NumberFormat('en-NG', {
        style: 'currency',
        currency: 'NGN'
    }).format(amount / 100);
};

export default function FinancialDashboardPage() {
    const [data, setData] = useState<FinancialData | null>(null);
    const [page, setPage] = useState(1);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [checkingId, setCheckingId] = useState<string | null>(null);
    const [checkMessage, setCheckMessage] = useState('');
    const [checkedId, setCheckedId] = useState<string | null>(null);

    const load = async () => {
        setLoading(true);
        setError('');

        try {
            const response = await api.get('/dashboard/financials', { params: { page } });
            setData(response.data);
        } catch {
            setError('Unable to load financial reporting.');
        } finally {
            setLoading(false);
        }
    };

    const checkPaystack = async (id: string) => {
        setCheckingId(id);
        setCheckedId(id);
        setCheckMessage('');
        try {
            const { data: result } = await api.post<{ settlementStatus: string }>(
                `/dashboard/financials/${encodeURIComponent(id)}/reconcile`, {}, { timeout: 120000 }
            );
            const status = result.settlementStatus.replaceAll('_', ' ');
            setCheckMessage(['unknown', 'not configured'].includes(status)
                ? 'Payment checked. PayVerify has no confirmed payout batch for this charge.'
                : `Paystack settlement status: ${status}.`);
            await load();
        } catch {
            setCheckMessage('Paystack check could not be completed. Refresh to see any records saved before the error.');
        } finally {
            setCheckingId(null);
        }
    };

    useEffect(() => {
        void load();

        let active = true;
        let refreshing = false;

        const timer = window.setInterval(async () => {
            if (document.hidden || refreshing || !active) return;

            refreshing = true;
            try {
                const response = await api.get('/dashboard/financials', { params: { page } });
                if (active) setData(response.data);
            } catch {
                // Preserve the last successful financial report.
            } finally {
                refreshing = false;
            }
        }, 60000);

        return () => {
            active = false;
            window.clearInterval(timer);
        };
    }, [page]);

    const s = data?.summary;

    const cards = s ? [
        ['Gross paid sales', money(s.grossKobo)],
        ['Recorded PayVerify commission',
            money(s.recordedCommissionKobo)],
        ['Merchant allocation before gateway fees',
            money(s.recordedMerchantAllocationKobo)],
        ['Recorded Paystack charges', money(s.recordedGatewayFeeKobo)],
        ['Recorded net merchant allocation', money(s.recordedNetMerchantAllocationKobo)],
        ['Confirmed settlements', s.settledTransactions],
        ['Pending settlements', s.pendingSettlements ?? '—'],
        ['Unverified settlements', s.unverifiedSettlements ?? '—']
    ] : [];

    return (
        <div className="container-fluid py-4 pv-financial-gloss">
            <div className="d-flex flex-wrap justify-content-between align-items-center mb-4">
                <div>
                    <h2>Financials &amp; Settlements</h2>
                    <p className="text-muted mb-0">
                        {data?.scope === 'all'
                            ? 'Platform-wide financial reporting'
                            : 'Your business financial reporting'}
                    </p>
                </div>

                <div className="d-flex gap-2">
                    <Link to="/dashboard" className="btn btn-outline-secondary">
                        Dashboard
                    </Link>
                    <button
                        className="btn btn-primary"
                        onClick={load}
                        disabled={loading}
                    >
                        Refresh
                    </button>
                </div>
            </div>

            {loading && <p>Loading financial data...</p>}
            {error && <div className="alert alert-danger">{error}</div>}

            {!loading && !error && s && (
                <>
                    <div className="row g-3 mb-4">
                        {cards.map(([label, value]) => (
                            <div className="col-12 col-md-6 col-xl-4" key={label}>
                                <div className="card shadow-sm h-100">
                                    <div className="card-body">
                                        <small className="text-muted">{label}</small>
                                        <h4 className="mt-2 mb-0">{value}</h4>
                                    </div>
                                </div>
                            </div>
                        ))}
                    </div>

                    <div className="alert alert-info">
                        Commission totals include recorded snapshots only.
                        Missing snapshots: {s.missingCommissionSnapshots}.
                        Payments without recorded gateway fees:
                        {' '}{s.missingGatewayFees}.
                        Merchant allocations exclude gateway fees and
                        refund adjustments. Settlement amounts are shown when the Paystack payout can be attributed to one transaction.
                    </div>

                    <div className="card shadow-sm">
                        <div className="card-body">
                            <h5>Paid transactions</h5>

                            <p className="text-muted">
                                {s.paidTransactions} paid transactions.
                            </p>

                            <div className="table-responsive">
                                <table className="table table-hover align-middle">
                                    <thead>
                                        <tr>
                                            <th>Reference</th>
                                            <th>Merchant</th>
                                            <th>Gross</th>
                                            <th>PayVerify fee</th>
                                            <th>Paystack fee</th>
                                            <th>Fee bearer</th>
                                            <th>Merchant allocation</th>
                                            <th>Net merchant allocation</th>
                                            <th>Settled amount</th>
                                            <th>Settlement status</th>
                                            <th>Paystack</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {data?.transactions.map(row => (
                                            <tr key={row.id}>
                                                <td>
                                                    {row.purchaseOrderId ? (
                                                        <Link to={'/purchase-orders/' + row.purchaseOrderId}
                                                            className="link-light text-decoration-underline"
                                                            state={{ returnTo: '/financials' }}>
                                                            {row.reference || `PO-${row.purchaseOrderId}`}
                                                        </Link>
                                                    ) : (row.reference || row.id)}
                                                </td>
                                                <td>{row.merchantName}</td>
                                                <td>{money(row.grossKobo)}</td>
                                                <td>{money(row.commissionKobo)}</td>
                                                <td>{money(row.gatewayFeeKobo)}</td>
                                                <td>{row.feeBearer === 'subaccount'
                                                    ? 'Merchant'
                                                    : row.feeBearer === 'account'
                                                        ? 'Platform'
                                                        : 'Unknown'}</td>
                                                <td>{money(row.merchantAllocationKobo)}</td>
                                                <td>{money(row.netMerchantAllocationKobo)}</td>
                                                <td>{row.settlementAmountKobo == null && ['success', 'settled'].includes(row.settlementStatus.toLowerCase())
                                                    ? 'Part of a payout batch'
                                                    : money(row.settlementAmountKobo)}</td>
                                                <td>
    {['success', 'settled'].includes(row.settlementStatus.toLowerCase()) ? (
        <>
            <span className="text-success fw-bold">SETTLED</span>
            {row.settlementDate && (
                <time className="d-block mt-1" dateTime={row.settlementDate}>
                    {new Date(row.settlementDate).toLocaleDateString('en-NG', {
                        timeZone: 'Africa/Lagos', dateStyle: 'medium',
                    })}
                </time>
            )}
        </>
    ) : (
        <span className="text-warning fw-semibold">
            {['unknown', 'not_configured'].includes(row.settlementStatus.toLowerCase())
                ? 'UNVERIFIED'
                : row.settlementStatus.replace(/_/g, ' ').toUpperCase()}
        </span>
    )}
</td>
                                                <td>
                                                    <button type="button" className="btn btn-sm btn-outline-secondary"
                                                        disabled={!!checkingId || !row.reference}
                                                        onClick={() => void checkPaystack(row.id)}>
                                                        {checkingId === row.id ? 'Checking…' : 'Check Paystack'}
                                                    </button>
                                                    {checkedId === row.id && checkMessage && <small className="d-block mt-2" role="status">{checkMessage}</small>}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>

                                {!data?.transactions.length && (
                                    <p className="text-center text-muted py-4">
                                        No paid transactions yet.
                                    </p>
                                )}
                            </div>
                            {data?.pagination?.totalPages && data.pagination.totalPages > 1 ? (
                                <nav className="d-flex flex-wrap gap-2 align-items-center mt-3" aria-label="Paid transactions pagination">
                                    <button className="btn btn-outline-secondary" disabled={data.pagination.page <= 1}
                                        onClick={() => setPage(data.pagination.page - 1)}>Previous</button>
                                    <span role="status">Page {data.pagination.page} of {data.pagination.totalPages}</span>
                                    <button className="btn btn-outline-secondary" disabled={data.pagination.page >= data.pagination.totalPages}
                                        onClick={() => setPage(data.pagination.page + 1)}>Next</button>
                                </nav>
                            ) : null}
                        </div>
                    </div>
                </>
            )}
        </div>
    );
}
