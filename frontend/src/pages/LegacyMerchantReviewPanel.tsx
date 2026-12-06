import { useEffect, useState } from 'react';
import api from '../services/api';

type LegacyMerchant = { id: number; name: string };
const path = '/settlement-ownership/admin/legacy-merchants';

export default function LegacyMerchantReviewPanel({ initialMerchant = 0, onlyMerchant, onDecision, approvalBlocked, approveLabel = 'Approve Application' }: {
    initialMerchant?: number; onlyMerchant?:number; onDecision?:()=>void; approvalBlocked?:boolean; approveLabel?:string;
}) {
    const [merchants, setMerchants] = useState<LegacyMerchant[] | null>(null);
    const [unavailable, setUnavailable] = useState(false);
    const [selected, setSelected] = useState(initialMerchant);
    const [reason, setReason] = useState('');
    const [confirmed, setConfirmed] = useState(false);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');

    const refresh = async () => {
        const { data } = await api.get<LegacyMerchant[]>(path, { params: { merchantId: onlyMerchant } });
        setMerchants(data);
    };
    useEffect(() => { void refresh().catch(() => setUnavailable(true)); }, []);
    if (!merchants) return onlyMerchant || (initialMerchant && unavailable) ? (
        <section id="legacy-review" className="border rounded p-3 mb-3">
            <h2 className="h5">Existing merchant reconciliation</h2>
            <p>{unavailable ? 'Verified linked-account approval is unavailable in this environment.' : 'Checking linked-account approval requirements…'}</p>
            {onlyMerchant ? <button type="button" className="btn btn-primary" disabled>{approveLabel}</button> : null}
        </section>
    ) : null;

    const reconcile = async () => {
        if (!selected || !confirmed || reason.trim().length < 10 || busy || approvalBlocked ||
            (onlyMerchant && !window.confirm('Record the independently verified linked-account approval?'))) return;
        setBusy(true);
        setMessage('');
        try {
            await api.post(`${path}/${selected}/reconcile`, { reason, confirmIndependentReview: confirmed });
            setSelected(0);
            setReason('');
            setConfirmed(false);
            setMessage('Merchant reconciled and approved.');
            onDecision?.();
            await refresh();
        } catch (failure) {
            const response = failure as { response?: { data?: { message?: string } } };
            setMessage(response.response?.data?.message ?? 'Reconciliation status could not be confirmed. Refresh before retrying.');
        } finally {
            setBusy(false);
        }
    };

    return <section id="legacy-review" className="border rounded p-3 mb-3">
        <h2 className="h5">Existing merchant reconciliation</h2>
        {!merchants.length && <>
            {onlyMerchant ? <button type="button" className="btn btn-primary" disabled>{approveLabel}</button> : null}
            <p>{onlyMerchant ? 'Approval requires a pending live application submitted for this existing settlement link.' : 'No pending merchants with linked settlement accounts.'}</p>
        </>}
        {merchants.length > 0 && <>
            {!onlyMerchant && <label className="d-block">Merchant
                <select disabled={busy} value={selected} onChange={event => {
                    setSelected(Number(event.target.value)); setReason(''); setConfirmed(false);
                }}>
                    <option value={0}>Select a merchant</option>
                    {merchants.map(merchant => <option key={merchant.id} value={merchant.id}>{merchant.name} ({merchant.id})</option>)}
                </select>
            </label>}
            <label className="d-block">Independent review reason
                <textarea maxLength={500} disabled={busy || !selected} value={reason} onChange={event => setReason(event.target.value)} />
            </label>
            <label className="d-block">
                <input type="checkbox" disabled={busy || !selected} checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
                {' '}I independently reviewed this merchant’s authority over the saved settlement account.
            </label>
            <button type="button" className="btn btn-primary" disabled={busy || !selected || !confirmed || reason.trim().length < 10 || approvalBlocked} onClick={() => void reconcile()}>
                {onlyMerchant ? approveLabel : 'Reconcile and approve'}
            </button>
            {onlyMerchant && <p className="small mt-2">{approvalBlocked ? 'Resolve the approval prerequisites above first.' :
                'Confirm independent ownership and record a review reason before approving.'}</p>}
        </>}
        <p role="status">{message}</p>
    </section>;
}
