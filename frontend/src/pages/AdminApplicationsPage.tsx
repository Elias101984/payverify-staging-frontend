import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import api from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import OwnershipReviewPage from './OwnershipReviewPage';
import { ReviewStatus } from './ApprovalDashboardSummary';
import MerchantLifecyclePanel, { OperationalBadge } from '../components/MerchantLifecyclePanel';

type Row = { id:string; name:string; status:string; submitted_at:string; total:number };
const base = '/settlement-ownership/admin/application-directory';
const statuses = ['UNDER_REVIEW','ADDITIONAL_INFORMATION_REQUIRED','SETTLEMENT_APPROVED','APPROVED','REJECTED','SIMULATED_ACTIVATED','ACTIVATION_PENDING','RECONCILIATION_REQUIRED','ACTIVATION_FAILED'];
const label = (value:string) => value.replaceAll('_',' ').toLowerCase();

export function ApplicationDirectory() {
    const { user } = useAuth();
    const [searchParams, setSearchParams] = useSearchParams();
    const [rows,setRows] = useState<Row[]>([]);
    const [counts,setCounts] = useState<{status:string;count:number}[]>([]);
    const [q,setQ] = useState('');
    const status = searchParams.get('status') ?? '';
    const [date,setDate] = useState('');
    const [page,setPage] = useState(1);
    const [error,setError] = useState('');
    const [loading,setLoading] = useState(true);
    const load = async (signal?:AbortSignal) => {
        setLoading(true); setError('');
        try {
            const {data} = await api.get(base, {params:{q,status,date,page},signal});
            if (!signal?.aborted) { setRows(data.rows); setCounts(data.counts); }
        } catch { if (!signal?.aborted) setError('Applications could not be loaded.'); }
        finally { if (!signal?.aborted) setLoading(false); }
    };
    useEffect(() => {
        if (user?.role !== 'admin') return;
        const abort = new AbortController();
        const timer = setTimeout(() => void load(abort.signal),200);
        return () => { clearTimeout(timer); abort.abort(); };
    }, [q,status,date,page,user?.role]);
    if (user?.role !== 'admin') return <p>Access denied.</p>;
    return <main className="container pv-onboarding py-4">
        <h1>Merchant applications</h1>
        <div className="pv-review-grid my-3">{['UNDER_REVIEW','ADDITIONAL_INFORMATION_REQUIRED','APPROVED','REJECTED'].map(state =>
            <article className="p-3 text-capitalize" key={state}>{label(state)} <strong>{counts.find(c=>c.status===state)?.count ?? 0}</strong></article>)}</div>
        <div className="pv-review-grid">
            <label>Search merchant or application<input className="form-control" value={q} onChange={e=>{setQ(e.target.value);setPage(1);}} /></label>
            <label>Status<select className="form-select" value={status} onChange={e=>{setSearchParams(e.target.value ? {status:e.target.value} : {});setPage(1);}}>
                <option value="">All statuses</option>{statuses.map(v=><option key={v} value={v}>{label(v)}</option>)}</select></label>
            <label>Submission date (UTC)<input className="form-control" type="date" value={date} onChange={e=>{setDate(e.target.value);setPage(1);}} /></label>
        </div>
        <button onClick={()=>void load()}>Refresh applications</button>
        {loading && <p role="status">Loading applications…</p>}{error && <p role="alert">{error}</p>}
        {!loading && !error && rows.length===0 && <p>No applications match these filters.</p>}
        {rows.map(row=><article className="p-3 mb-2" key={row.id}><h2 className="h5">{row.name}</h2>
            <p>Application {row.id} · {label(row.status)} · {new Date(row.submitted_at).toLocaleString()}</p>
            <Link className="btn btn-primary" to={'/admin/applications/'+row.id}>View Application</Link></article>)}
        <button disabled={page<=1} onClick={()=>setPage(page-1)}>Previous</button>
        <button disabled={(rows[0]?.total ?? 0)<=page*20} onClick={()=>setPage(page+1)}>Next</button>
    </main>;
}

type Detail = {
    application: Record<string,unknown>;
    eligibility: Record<string,unknown>[];
    legal: Record<string,unknown>[];
    history: Record<string,unknown>[];
    restrictions: string[];
};

const show = (value:unknown) => value === true ? 'Yes' : value === false ? 'No' : value == null ? 'Unavailable' : String(value);
const fields = (pairs: [string,unknown][]) => <dl>{pairs.map(([name,value])=><div key={name}><dt>{name}</dt><dd>{show(value)}</dd></div>)}</dl>;
const indicator = (verified: boolean, yes: string, no: string) =>
    <span className={'pv-review-status '+(verified ? 'verified' : 'pending')}>{verified ? yes : no}</span>;
const dateTime = (value: unknown) => value ? new Date(String(value)).toLocaleString() : 'Unavailable';

const HISTORY_PAGE_SIZE = 5;

function ApplicationHistory({ submittedAt, entries }: { submittedAt: unknown; entries: Detail['history'] }) {
    const [page, setPage] = useState(1);
    const pageCount = Math.max(1, Math.ceil(entries.length / HISTORY_PAGE_SIZE));
    const currentPage = Math.min(page, pageCount);
    const start = (currentPage - 1) * HISTORY_PAGE_SIZE;
    const visibleEntries = entries.slice(start, start + HISTORY_PAGE_SIZE);

    return <section className="pv-review-card">
        <h2>Application history</h2>
        <p>Submitted {dateTime(submittedAt)}</p>
        {visibleEntries.length ? <ul className="mb-0">
            {visibleEntries.map((entry, index) => <li key={start + index}>
                {dateTime(entry.recorded_at)} · <ReviewStatus status={String(entry.status)} />
                {entry.reviewer_id ? ' · Administrator ' + entry.reviewer_id : ''}
                {entry.reason ? ' · ' + entry.reason : ''}
                {entry.merchant_response ? ' · Merchant response: ' + entry.merchant_response : ''}
            </li>)}
        </ul> : <p>No additional history was recorded for this application.</p>}
        {pageCount > 1 && <nav className="d-flex flex-wrap align-items-center gap-2 mt-3" aria-label="Application history pagination">
            <button type="button" className="btn btn-sm btn-outline-secondary" disabled={currentPage === 1}
                onClick={() => setPage(currentPage - 1)}>Previous</button>
            <span role="status">Page {currentPage} of {pageCount}</span>
            <button type="button" className="btn btn-sm btn-outline-secondary" disabled={currentPage === pageCount}
                onClick={() => setPage(currentPage + 1)}>Next</button>
        </nav>}
    </section>;
}

export function ApplicationDetails() {
    const { id } = useParams();
    const { user } = useAuth();
    const [detail,setDetail] = useState<Detail|null>(null);
    const [error,setError] = useState('');
    const [revision,setRevision] = useState(0);
    useEffect(() => {
        if (user?.role!=='admin') return;
        const abort = new AbortController();
        setDetail(previous=>String(previous?.application.id)===id ? previous : null); setError('');
        void api.get<Detail>(base+'/'+id,{signal:abort.signal}).then(({data})=>setDetail(data))
            .catch(()=>{if (!abort.signal.aborted) setError('Application not found or unavailable.');});
        return () => abort.abort();
    }, [id,user?.role,revision]);
    if (user?.role!=='admin') return <p>Access denied.</p>;
    if (!detail) return <main className="pv-onboarding p-4"><p role="status">{error || 'Loading application…'}</p></main>;
    const a = detail.application;
    const alreadyApproved = a.operational_status==='ACTIVE' && a.status==='APPROVED';
    const approvalBlocked = !a.email_verified_at || a.business_complete===false || a.current_legal===false ||
        !detail.eligibility.some(e=>e.current===true) ||
        a.operational_status==='SUSPENDED' || a.operational_status==='REJECTED';
    const requirements = [
        ...detail.restrictions,
        ...(!a.email_verified_at ? ['Verify the merchant’s email address before approving.'] : []),
        ...(a.business_complete === false ? ['Complete the business name, representative and contact phone.'] : []),
        ...(!detail.eligibility.some(e=>e.current === true) ? ['The current mandatory eligibility attestation is missing.'] : []),
        ...(a.profile_changed === true ? ['Revalidate the current profile. It changed after submission.'] : []),
        ...(a.linked === true && !a.request_id ? ['Confirm independent ownership evidence through linked-account reconciliation before live approval.'] : []),
        ...(!a.linked && !a.request_id ? ['A settlement ownership review is required.'] : []),
        ...(a.status === 'ADDITIONAL_INFORMATION_REQUIRED' ? ['Awaiting the merchant’s response before review can resume.'] : [])
    ];
    if (a.operational_status==='SUSPENDED') requirements.push('Reinstate the merchant account before any operational access can resume.');
    if (a.operational_status==='REJECTED') requirements.push('The merchant account has been rejected.');
    return <main className="pv-onboarding pv-application-detail">
        <header>
            <Link to="/admin/applications">All merchant applications</Link>
            <h1>{show(a.name)}</h1>
            <div className="d-flex flex-wrap align-items-center gap-2">
                Application #{id} <ReviewStatus status={String(a.status)} />
                {Boolean(a.operational_status) && <><span>Merchant account</span><OperationalBadge status={String(a.operational_status)} /></>}
            </div>
        </header>
        <div className="pv-application-cards">
            <section className="pv-review-card"><h2>Business information</h2>{fields([
                ['Business name',a.name],['Merchant ID',a.merchant_id],['Registration number',a.cac_number]
            ])}</section>
            <section className="pv-review-card"><h2>Authorized representative and contact</h2>{fields([
                ['Representative',a.representative_name],['Business email',a.email],['Contact phone',a.phone]
            ])}</section>
            <section className="pv-review-card"><h2>Email verification and eligibility</h2>
                <p>{indicator(!!a.email_verified_at,'Email verified','Email verification pending')} {a.email_verified_at ? dateTime(a.email_verified_at) : ''}</p>
                {detail.eligibility.map((e,i)=><div key={i}>{fields([['Policy',e.policy_version],['Age confirmed',e.age_confirmed],
                    ['Representative confirmed',e.authorized_representative_confirmed],['Attested',dateTime(e.attested_at)]])}</div>)}
                {!detail.eligibility.length && <p>No eligibility attestation recorded.</p>}
            </section>
            <section className="pv-review-card"><h2>Legal agreements and acknowledgments</h2>
                {detail.legal.length ? <ul className="mb-0">{detail.legal.map((d,i)=><li key={i}>
                    <strong className="text-capitalize">{label(String(d.document_type))}</strong> · v{show(d.version)} · {show(d.scope)}<br />
                    <small>Acknowledged {dateTime(d.acknowledged_at)}</small>
                </li>)}</ul> : <p>No acknowledgments recorded.</p>}
            </section>
            <section className="pv-review-card"><h2>Settlement account</h2>{fields([
                ['Account type',a.ownership_type ? label(String(a.ownership_type)) : null],['Bank',a.bank_name ?? a.bank_code],
                ['Masked account',a.account_last_four ? '••••'+a.account_last_four : null]
            ])}</section>
            <section className="pv-review-card"><h2>Ownership verification and evidence</h2>
                {Boolean(a.settlement_status) && <p><ReviewStatus status={String(a.settlement_status)} /></p>}
                {a.request_id ? <a href="#application-decisions">Open verified account details and supporting evidence</a>
                    : <p>There is no separate ownership request on this application.</p>}
            </section>
            <section className="pv-review-card"><h2>Paystack subaccount reconciliation</h2>
                <p>{a.linked === true ? 'Existing settlement linkage on file.' : 'No existing settlement linkage on file.'}</p>
                <p>{a.linked === true && !a.request_id ? 'Independent review is required to use the existing account for approval.' : 'Settlement review determines the next activation step.'}</p>
            </section>
            <ApplicationHistory key={String(a.id)} submittedAt={a.submitted_at} entries={detail.history} />
            <section className="pv-review-card"><h2>Administrator review findings</h2>{fields([
                ['Review reason',a.review_reason],['Internal note',a.internal_review_note],['Merchant response',a.merchant_response]
            ])}
                <details className="mt-3"><summary>Submitted information</summary>
                    {a.submitted_snapshot ? fields(Object.entries(a.submitted_snapshot).map(([key,value])=>[key.replaceAll('_',' '),value]))
                        : <p>This application predates submission snapshots.</p>}
                </details>
            </section>
            <section className="pv-review-card" id="application-decisions"><h2>Approval requirements and decisions</h2>
                {requirements.length > 0 && <ul className="pv-requirements">{requirements.map(reason=><li key={reason}>{reason}</li>)}</ul>}
                <OwnershipReviewPage key={String(a.id)} embeddedRequest={a.request_id ? String(a.request_id) : undefined}
                    embeddedMerchant={!a.request_id ? Number(a.merchant_id) : undefined} embeddedApplication={String(a.id)}
                    alreadyApproved={alreadyApproved} approvalBlocked={approvalBlocked} linked={a.linked===true}
                    onDecision={()=>setRevision(value=>value+1)} />
            </section>
            <section className="pv-review-card"><MerchantLifecyclePanel merchantId={Number(a.merchant_id)} compact onChange={()=>setRevision(value=>value+1)} /></section>
        </div>
    </main>;
}
