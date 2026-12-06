import { Link, useSearchParams } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import api from '../services/api';
import PendingApplicationPanel from './PendingApplicationPanel';
import LegacyMerchantReviewPanel from './LegacyMerchantReviewPanel';
import ActivationRecoveryPanel from './ActivationRecoveryPanel';

type Request = { id:string; business_name:string; account_last_four:string; status:string; gateway_mode:string };
type Evidence = { id:string; mime_type:string; size_bytes:number };
type Holder = { accountName:string|null; submittedAccountName?:string; accountLastFour:string; bankCode:string; ownershipType:string };
type Props = {
    embeddedRequest?:string; embeddedMerchant?:number; embeddedApplication?:string; onDecision?:()=>void;
    alreadyApproved?:boolean; approvalBlocked?:boolean; linked?:boolean;
};
const base = '/settlement-ownership/admin';
const decisions = [
    ['APPROVED','Approve Application','btn-primary'],
    ['ADDITIONAL_INFORMATION_REQUIRED','Request Additional Information','btn-outline-warning'],
    ['REJECTED','Reject Application','btn-outline-danger'],
];

export default function OwnershipReviewPage({
    embeddedRequest, embeddedMerchant, embeddedApplication, onDecision, alreadyApproved, approvalBlocked, linked
}:Props = {}) {
    const [search] = useSearchParams();
    const requestId = embeddedRequest || search.get('request');
    const legacyMerchant = embeddedMerchant || Number(search.get('legacyMerchant') || 0);
    const {user, token} = useAuth();
    const [rows, setRows] = useState<Request[]>([]);
    const [selected, setSelected] = useState('');
    const [docs, setDocs] = useState<Evidence[]>([]);
    const [holder, setHolder] = useState<Holder|null>(null);
    const [existingCode, setExistingCode] = useState('');
    const [revalidated, setRevalidated] = useState(false);
    const [internalNote, setInternalNote] = useState('');
    const [reason, setReason] = useState('');
    const [message, setMessage] = useState('');
    const [busy, setBusy] = useState(false);
    const active = rows.find(row=>row.id===selected);
    const refresh = async (signal?:AbortSignal) => {
        const {data} = await api.get<Request[]>(base+'/requests',{signal});
        if (!signal?.aborted) setRows(data);
    };
    useEffect(()=>{
        if(user?.role!=='admin' || !token || (embeddedApplication && !embeddedRequest)) return;
        const abort = new AbortController();
        void refresh(abort.signal).catch(()=>{
            if (!abort.signal.aborted) setMessage('Unable to load review queue.');
        });
        return () => abort.abort();
    },[token,user?.role,embeddedApplication,embeddedRequest]);
    if(user?.role!=='admin') return <p>Access denied.</p>;

    const open = async (id:string) => {
        if(busy) return;
        setBusy(true); setSelected(id); setExistingCode(''); setInternalNote(''); setRevalidated(false);
        setDocs([]); setHolder(null); setReason(''); setMessage('');
        try {
            const [documents,account] = await Promise.all([
                api.get<Evidence[]>(`${base}/requests/${id}/documents`),
                api.get<Holder>(`${base}/requests/${id}/account-holder`),
            ]);
            setDocs(documents.data); setHolder(account.data);
        } catch { setMessage('Unable to load account holder or evidence. Reopen the request before deciding.'); }
        finally { setBusy(false); }
    };
    const download = async (id:string,mime:string) => {
        try {
            const {data} = await api.get<Blob>(`${base}/documents/${id}`, {responseType:'blob'});
            const url = URL.createObjectURL(data);
            const link = document.createElement('a');
            link.href = url;
            link.download = `ownership-${id}.${mime==='image/png' ? 'png' : 'jpg'}`;
            link.click();
            window.setTimeout(()=>URL.revokeObjectURL(url),1000);
        } catch { setMessage('Document unavailable.'); }
    };
    const decide = async (decision:string) => {
        if (!reason.trim() || busy || !holder || !window.confirm('Record this review decision?')) return;
        setBusy(true);
        try {
            await api.post(`${base}/requests/${selected}/decision`, {
                decision,reason,internalNote,confirmRevalidatedProfile:revalidated,
                ...(decision==='APPROVED' && active?.gateway_mode==='live' && existingCode.trim()
                    ? {existingSubaccountCode:existingCode.trim()} : {}),
            });
            setSelected(''); setDocs([]); setHolder(null); setMessage('Decision recorded.');
            onDecision?.();
            await refresh();
        } catch (failure) {
            const err = failure as {response?:{data?:{code?:string; message?:string}}};
            if (err.response?.data?.code === 'BANK_VERIFICATION_COMPLETED') {
                try {
                    const account = await api.get<Holder>(`${base}/requests/${selected}/account-holder`);
                    setHolder(account.data);
                } catch {
                    setMessage('Paystack verified the account. Reopen the request to load the verified account holder.');
                    return;
                }
            }
            setMessage(err.response?.data?.message || 'Decision could not be confirmed. Refresh before retrying.');
        } finally { setBusy(false); }
    };

    const requests = rows.filter(row=> !embeddedMerchant && (!requestId || row.id===requestId));
    const canDecide = active?.status==='PENDING_REVIEW' && !alreadyApproved;
    const showActions = !!embeddedApplication || !!selected || requests.length>0;
    const ownershipControls = <div className="pv-review-decision" id="ownership-requests">
        <p role="status">{message}</p>
        {!embeddedApplication && <button type="button" onClick={()=>void refresh().catch(()=>setMessage('Unable to refresh.'))}>Refresh ownership requests</button>}
        {requests.map(row=><p key={row.id}>
            <button type="button" className="btn btn-outline-light" disabled={busy} onClick={()=>void open(row.id)}>
                {embeddedApplication ? 'Load verified account and evidence' : `${row.business_name} · ••••${row.account_last_four} · ${row.status}`}
            </button>
        </p>)}
        {embeddedRequest && requests.length===0 && <p>Ownership request details have not loaded.</p>}
        {selected && <div>
            <h3 className="h6">Verified account holder</h3>
            {holder ? <p>{holder.accountName ?? 'Paystack verification pending'} · ••••{holder.accountLastFour} · Bank code {holder.bankCode} · {holder.ownershipType}</p>
                : <p>Account information unavailable or loading.</p>}
            {holder?.submittedAccountName && <p>Name entered by merchant · {holder.submittedAccountName}</p>}
            <h3 className="h6">Supporting evidence</h3>
            {docs.map(doc=><p key={doc.id}><button type="button" onClick={()=>void download(doc.id,doc.mime_type)}>Download inspected document ({doc.size_bytes} bytes)</button></p>)}
            {holder && docs.length===0 && <p>No supporting documents attached.</p>}
            {active?.status==='PENDING_REVIEW' && <>
                <label>Merchant-facing review reason<textarea maxLength={1000} value={reason} onChange={e=>setReason(e.target.value)} /></label>
                {embeddedApplication && <>
                    <label>Internal administrator notes<textarea maxLength={1000} value={internalNote} onChange={e=>setInternalNote(e.target.value)} /></label>
                    <label><input type="checkbox" checked={revalidated} onChange={e=>setRevalidated(e.target.checked)} /> I revalidated any changes to the submitted profile.</label>
                </>}
                {active.gateway_mode==='live' && <label>Existing Paystack subaccount code (optional) <input value={existingCode} maxLength={100} disabled={busy} onChange={e=>setExistingCode(e.target.value)} /></label>}
            </>}
        </div>}
        {showActions && <div className="pv-review-decision-actions">{decisions.map(([value,label,tone])=>
            <button type="button" key={value} className={'btn '+tone}
                disabled={!canDecide || busy || !reason.trim() || !holder || (value==='APPROVED' && approvalBlocked)}
                onClick={()=>void decide(value)}>{value==='APPROVED' && alreadyApproved ? 'Already Approved'
                    : value==='APPROVED' && holder && !holder.accountName ? 'Verify account with Paystack' : label}</button>)}</div>}
        {showActions && <p className="small mt-2">
            {alreadyApproved ? 'Application approved and merchant account active.'
                : active && !canDecide ? 'This settlement request is no longer awaiting a review decision.'
                : !holder ? 'Load the verified account and supporting evidence to review this request.'
                : approvalBlocked ? 'Resolve the approval requirements shown above.'
                : !reason.trim() ? 'Enter a merchant-facing review reason to record a decision.'
                : 'Approval records the settlement review decision. Activation is a separate step.'}
        </p>}
    </div>;
    if (embeddedApplication) return embeddedRequest ? ownershipControls : <>
        <PendingApplicationPanel onlyApplication={embeddedApplication} onDecision={onDecision} />
        {alreadyApproved || !linked ? <div className="pv-review-decision">
            <button type="button" className="btn btn-primary" disabled>{alreadyApproved ? 'Already Approved' : 'Approve Application'}</button>
            <p>{alreadyApproved ? 'Application approved and merchant account active.' : 'Independent settlement verification is required before approval.'}</p>
        </div> : <LegacyMerchantReviewPanel key={legacyMerchant} initialMerchant={legacyMerchant} onlyMerchant={legacyMerchant}
            approvalBlocked={approvalBlocked} onDecision={onDecision} />}
    </>;
    return <main className="container pv-onboarding py-4">
        <h1>Settlement ownership review</h1>
        <Link to="/dashboard" className="btn btn-outline-info btn-sm mb-3">Back to Dashboard</Link>
        <PendingApplicationPanel />
        <ActivationRecoveryPanel />
        <LegacyMerchantReviewPanel key={legacyMerchant} initialMerchant={legacyMerchant} />
        {ownershipControls}
    </main>;
}
