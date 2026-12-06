import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../services/api';
import '../components/AdminReview.css';

type Summary = {
    counts: { status: string; count: number }[];
    openSettlementChanges: number;
    rows: { id: string; name: string; status: string; submitted_at: string; linked: boolean; ownership_type: string | null }[];
};

export const reviewLabel = (value: string) => value.replaceAll('_', ' ').toLowerCase();

export function ReviewStatus({ status }: { status: string }) {
    const tone = ['APPROVED', 'SETTLEMENT_APPROVED', 'SIMULATED_ACTIVATED', 'ACTIVATED'].includes(status) ? 'verified'
        : ['REJECTED', 'ACTIVATION_FAILED'].includes(status) ? 'failed' : 'pending';
    return <span className={'pv-review-status '+tone}>{reviewLabel(status)}</span>;
}

export default function ApprovalDashboardSummary() {
    const [summary, setSummary] = useState<Summary | null>(null);
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        setFailed(false);
        void api.get<Summary>('/settlement-ownership/admin/application-directory', {signal:controller.signal})
            .then(({data}) => setSummary(data))
            .catch(() => { if (!controller.signal.aborted) setFailed(true); });
        return () => controller.abort();
    }, [attempt]);

    const count = (status: string) => summary ? summary.counts.find(row => row.status === status)?.count ?? 0 : '—';
    const tiles = [
        { label:'Pending merchant applications', count:count('UNDER_REVIEW'), href:'/admin/applications?status=UNDER_REVIEW' },
        { label:'Open settlement account changes', count:summary?.openSettlementChanges ?? '—', href:'/admin/ownership#ownership-requests' },
        { label:'Additional information required', count:count('ADDITIONAL_INFORMATION_REQUIRED'), href:'/admin/applications?status=ADDITIONAL_INFORMATION_REQUIRED' },
        { label:'Approved applications', count:count('APPROVED'), href:'/admin/applications?status=APPROVED' },
    ];
    return <section className="pv-approval-workspace pv-approval-summary" aria-labelledby="approval-summary-title">
        <header className="pv-approval-header">
            <h3 className="pv-approval-heading" id="approval-summary-title">Settlement &amp; Merchant Approvals</h3>
            <Link to="/admin/ownership" className="btn btn-primary">Open Approval Workspace</Link>
        </header>
        <div className="pv-approval-tiles">{tiles.map(tile => <Link to={tile.href} key={tile.label}>
            <strong>{tile.count.toLocaleString()}</strong><span>{tile.label}</span>
        </Link>)}</div>
        <h4 className="h6">Recent applications</h4>
        {failed && <p role="alert">Application activity could not be loaded. <button type="button" className="btn btn-outline-light btn-sm" onClick={()=>setAttempt(attempt+1)}>Retry</button></p>}
        {!summary && !failed && <p role="status">Loading applications…</p>}
        {summary?.rows.length === 0 && <p>No submitted applications.</p>}
        <ul className="pv-recent-applications">{summary?.rows.slice(0,5).map(row => <li key={row.id}>
            <div><strong>{row.name}</strong><small>Application #{row.id}</small></div>
            <time dateTime={row.submitted_at}>{new Date(row.submitted_at).toLocaleDateString()}</time>
            <ReviewStatus status={row.status} />
            <span>{row.linked ? 'Existing linkage' : row.ownership_type ? reviewLabel(row.ownership_type) + ' account' : 'Account type unavailable'}</span>
            <Link className="btn btn-outline-light btn-sm" to={'/admin/applications/'+row.id}>View Application</Link>
        </li>)}</ul>
    </section>;
}
