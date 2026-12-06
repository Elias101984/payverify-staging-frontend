import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../services/api';
import { applicationStatusLabels } from './ApplicationReviewPage';

type PendingApplication = {
    id: string; merchant_id: number; name: string; request_id: string | null; status: string;
    submitted_at: string; merchant_response: string | null;
};
const endpoint = '/settlement-ownership/admin/applications';

export default function PendingApplicationPanel({ onlyApplication, onDecision }: {
    onlyApplication?: string; onDecision?:()=>void;
} = {}) {
    const [rows, setRows] = useState<PendingApplication[] | null>(null);
    const [selected, setSelected] = useState<string | null>(null);
    const [internalNote,setInternalNote] = useState('');
    const [reason, setReason] = useState('');
    const [message, setMessage] = useState('');
    const [busy, setBusy] = useState(false);
    const load = async () => setRows((await api.get<PendingApplication[]>(endpoint)).data.filter(row=>!onlyApplication || row.id===onlyApplication));
    useEffect(() => {
        void load().catch(() => setMessage('Application review queue unavailable.'));
    }, []);

    const decide = async (id: string, decision: string) => {
        if (busy || reason.trim().length < 10 || !window.confirm('Record this review decision?')) return;
        setBusy(true);
        setMessage('');
        try {
            await api.post(`${endpoint}/${id}/decision`, { reason, decision, internalNote });
            setSelected(null);
            setReason('');
            onDecision?.();
            await load();
        } catch (failure) {
            const err = failure as { response?: { data?: { message?: string } } };
            setMessage(err.response?.data?.message ?? 'Review update could not be confirmed.');
        } finally { setBusy(false); }
    };
    return <section className={onlyApplication ? 'pv-review-decision' : 'border rounded p-3 mb-3'}>
        {!onlyApplication && <h2 className="h5">Merchant applications</h2>}
        {!onlyApplication && <Link className="btn btn-primary" to="/admin/applications">View application directory</Link>}
        <button type="button" onClick={() => void load().catch(() => setMessage('Application review queue unavailable.'))}>
            Refresh applications
        </button>
        {message && <p role="status">{message}</p>}
        {rows?.length === 0 && <p>No applications awaiting action.</p>}
        {rows?.map(row => <article key={row.id} className="border rounded p-2 mt-2">
            <strong>{row.name}</strong>{!onlyApplication && <Link className="ms-2" to={'/admin/applications/'+row.id}>View Application</Link>}
            <p>{applicationStatusLabels[row.status] ?? row.status} · {new Date(row.submitted_at).toLocaleString()}</p>
            {row.merchant_response && <p>Merchant response: {row.merchant_response}</p>}
            {row.request_id
                ? <Link to={`/admin/ownership?request=${encodeURIComponent(row.request_id)}#ownership-requests`}>Open ownership review</Link>
                : <>
                    {!onlyApplication && <Link to={`/admin/ownership?legacyMerchant=${row.merchant_id}#legacy-review`}>Open linked-account reconciliation</Link>}
                    {!onlyApplication && row.status === 'UNDER_REVIEW' && <button type="button" className="ms-2" disabled={busy}
                        onClick={() => { setSelected(row.id); setReason(''); setInternalNote(''); }}>Request information or reject</button>}
                    {(selected === row.id || (onlyApplication && row.status === 'UNDER_REVIEW')) && <div className="mt-2">
                        <label className="form-label d-block">Reason for the merchant
                            <textarea className="form-control" maxLength={500} value={reason} disabled={busy}
                                onChange={event => setReason(event.target.value)} />
                        </label>
                        <label className="form-label d-block">Internal review note
                            <textarea className="form-control" maxLength={1000} value={internalNote} disabled={busy}
                                onChange={event => setInternalNote(event.target.value)} />
                        </label>
                        <div className="pv-review-decision-actions">
                            <button type="button" className="btn btn-outline-warning" disabled={busy || reason.trim().length < 10} onClick={() => void decide(row.id, 'ADDITIONAL_INFORMATION_REQUIRED')}>
                                Request Additional Information
                            </button>
                            <button type="button" className="btn btn-outline-danger" disabled={busy || reason.trim().length < 10} onClick={() => void decide(row.id, 'REJECTED')}>
                                Reject Application
                            </button>
                        </div>
                    </div>}
                </>}
        </article>)}
    </section>;
}
