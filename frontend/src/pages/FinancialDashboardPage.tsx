import '../../src/PayVerifyGlass.css';
import './FinancialDashboardPage.css';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../services/api';

type Money = number | string | null;

type FinancialRow = {
    id: string;
    reference: string | null;
    merchantName: string;
    grossKobo: Money;
    commissionKobo: Money;
    merchantAllocationKobo: Money;
    gatewayFeeKobo: Money;
    netMerchantAllocationKobo: Money;
    feeBearer: string | null;
    settlementAmountKobo: Money;
    settlementStatus: string;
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
        unconfirmedSettlements: number;
    };
    transactions: FinancialRow[];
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
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');

    const load = async () => {
        setLoading(true);
        setError('');

        try {
            const response = await api.get('/dashboard/financials');
            setData(response.data);
        } catch {
            setError('Unable to load financial reporting.');
        } finally {
            setLoading(false);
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
                const response = await api.get('/dashboard/financials');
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
    }, []);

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
        ['Unconfirmed settlements', s.unconfirmedSettlements]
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
                        refund adjustments. Recorded settlement amounts
                        are not yet confirmed net bank credits.
                    </div>

                    <div className="card shadow-sm">
                        <div className="card-body">
                            <h5>Paid transactions</h5>
                            <p className="text-muted">
                                Showing up to 100 recent payments.
                                Total paid transactions: {s.paidTransactions}.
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
                                            <th>Recorded settlement</th>
                                            <th>Settlement status</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {data?.transactions.map(row => (
                                            <tr key={row.id}>
                                                <td>{row.reference || row.id}</td>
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
                                                    ? 'Batch confirmed'
                                                    : money(row.settlementAmountKobo)}</td>
                                                <td>
    {['success', 'settled'].includes(row.settlementStatus.toLowerCase()) ? (
        <span className="text-success fw-bold">
            SETTLED
        </span>
    ) : (
        <span className="text-warning fw-semibold">
            {row.settlementStatus === 'unknown'
                ? 'AWAITING CONFIRMATION'
                : row.settlementStatus.replace(/_/g, ' ').toUpperCase()}
        </span>
    )}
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
                        </div>
                    </div>
                </>
            )}
        </div>
    );
}
