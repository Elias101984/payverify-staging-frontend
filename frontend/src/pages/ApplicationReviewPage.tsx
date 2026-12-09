import ApplicationBrandReveal from '../components/ApplicationBrandReveal';
import { lazy, useEffect, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import api from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import SettlementAccountPanel from './SettlementAccountPanel';
import './ApplicationReviewPage.css';

const DashboardPage = lazy(() => import('./DashboardPage'));

type Application = { business_name: string; status: string; submitted_at: string; review_reason: string | null; request_id: string | null };
export const applicationStatusLabels: Record<string,string> = {
    UNDER_REVIEW: 'Under review',
    ADDITIONAL_INFORMATION_REQUIRED: 'Additional information required',
    REJECTED: 'Rejected',
    SETTLEMENT_APPROVED: 'Approved, awaiting activation',
    ACTIVATION_PENDING: 'Settlement activation pending',
    RECONCILIATION_REQUIRED: 'Settlement activation requires reconciliation',
    SIMULATED_ACTIVATED: 'Local test settlement completed',
    ACTIVATION_FAILED: 'Settlement activation needs attention',
    APPROVED: 'Approved'
};

export default function ApplicationReviewPage() {
    const { user, logout } = useAuth();
    const [searchParams] = useSearchParams();
    const [application, setApplication] = useState<Application | null | undefined>(undefined);
    const [message, setMessage] = useState('');
    const [response, setResponse] = useState('');
    const [busy, setBusy] = useState(false);
    const [refreshing, setRefreshing] = useState(false);
    const load = async () => {
        setRefreshing(true);
        try {
            const { data } = await api.get('/me/onboarding/application');
            setApplication(data.application);
            setMessage('');
        } catch { setMessage('Application status could not be loaded.'); }
        finally { setRefreshing(false); }
    };
    useEffect(() => { if (user?.role === 'merchant') void load(); }, [user?.id, user?.role]);
    if (user?.role !== 'merchant') return <Navigate to="/dashboard" replace />;
    if (application === null) return <Navigate to="/onboarding" replace />;

    const sendResponse = async () => {
        if (busy || response.trim().length < 10) return;
        setBusy(true);
        setMessage('');
        try {
            await api.post('/me/onboarding/application', { reviewResponse: response });
            setResponse('');
            await load();
        } catch (failure) {
            const err = failure as { response?: { data?: { message?: string } } };
            setMessage(err.response?.data?.message ?? 'Response could not be confirmed.');
        } finally { setBusy(false); }
    };

    const underReview = application?.status === 'UNDER_REVIEW';
    const reviewComplete = ['SETTLEMENT_APPROVED','ACTIVATION_PENDING','RECONCILIATION_REQUIRED','ACTIVATION_FAILED','APPROVED','SIMULATED_ACTIVATED'].includes(application?.status ?? '');
    const active = application?.status === 'APPROVED';
    const simulated = application?.status === 'SIMULATED_ACTIVATED';
    const activationInProgress = reviewComplete && !active && !simulated;
    const canPreviewDashboard = import.meta.env.DEV && simulated;
    if (canPreviewDashboard && searchParams.get('view') === 'dashboard') {
        return <DashboardPage preview />;
    }
    const steps = [
        ...['Email verification', 'Business information', 'Eligibility', 'Legal agreements', 'Settlement setup', 'Application submitted']
            .map(label => ({ label, complete: true, current: false })),
        { label: 'Administrator review', complete: reviewComplete, current: !reviewComplete },
        { label: 'Account activation', complete: active || simulated, current: activationInProgress }
    ];

    return <main className="pv-onboarding pv-application-review">
      <div className="pv-application-shell">
        <header className="pv-application-heading">
            <ApplicationBrandReveal />
            <h1>{underReview ? 'Application under review' : 'Merchant application'}</h1>
            {application && <p className="pv-application-merchant">{application.business_name}</p>}
        </header>
        {application === undefined && !message && <p role="status">Loading application status…</p>}
        {application && <>
            <div className="pv-application-layout">
                <section className="pv-application-summary" aria-labelledby="application-status-title">
                    <h2 id="application-status-title">Current status</h2>
                    <p className="pv-application-status" role="status">{applicationStatusLabels[application.status] ?? application.status}</p>
                    {underReview && <p>We’re reviewing your business and settlement information. We’ll notify you when there’s an update.</p>}
                    {application.review_reason && !underReview && <p>{application.review_reason}</p>}
                    <dl>
                        <dt>Submitted</dt>
                        <dd><time dateTime={application.submitted_at}>{new Date(application.submitted_at).toLocaleString()}</time></dd>
                    </dl>
                    {active && <Link className="pv-application-dashboard" to="/dashboard">Open dashboard</Link>}
                    {canPreviewDashboard && <Link to="?view=dashboard">Open dashboard preview</Link>}
                </section>
                <section className="pv-application-progress" aria-labelledby="application-progress-title">
                    <h2 id="application-progress-title">Application progress</h2>
                    <ol>
                        {steps.map((step, index) => <li key={step.label} className={step.complete ? 'is-complete' : undefined}
                            aria-current={step.current ? 'step' : undefined}>
                            <span className="pv-application-marker" aria-hidden="true">{step.complete ? '✓' : index + 1}</span>
                            <span>{step.label}{step.complete && <span className="visually-hidden"> completed</span>}</span>
                        </li>)}
                    </ol>
                </section>
            </div>
            {application.status === 'ADDITIONAL_INFORMATION_REQUIRED' && !application.request_id && <>
                <Link to="/onboarding?update=1">Update business information or agreements</Link>
                <label className="form-label d-block mt-2">Response to the review
                    <textarea className="form-control" maxLength={1000} disabled={busy} value={response}
                        onChange={event => setResponse(event.target.value)} />
                </label>
                <button type="button" className="btn btn-primary" disabled={busy || response.trim().length < 10}
                    onClick={() => void sendResponse()}>Send response for review</button>
            </>}
            {application.request_id && ['ADDITIONAL_INFORMATION_REQUIRED','SETTLEMENT_APPROVED','SIMULATED_ACTIVATED','APPROVED'].includes(application.status) &&
                <SettlementAccountPanel reviewRequestId={application.request_id} onActivated={load} onEvidenceSaved={load} />}
        </>}
        {message && <p className="pv-application-error" role="alert">{message}</p>}
        <footer className="pv-application-actions">
            <button type="button" className="btn pv-application-refresh" disabled={refreshing || busy} onClick={() => void load()}>
                {refreshing ? 'Checking status…' : 'Refresh application status'}
            </button>
            <button type="button" className="btn pv-application-signout" onClick={logout}>Sign out</button>
        </footer>
      </div>
    </main>;
}
