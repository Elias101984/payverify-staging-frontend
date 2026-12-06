import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../services/api';
import { ReviewStatus, reviewLabel } from '../pages/ApprovalDashboardSummary';
import LegacyMerchantReviewPanel from '../pages/LegacyMerchantReviewPanel';
import './AdminReview.css';

type Lifecycle = {
    name:string; id:number; operational_status:string; application_status:string|null; application_id:string|null;
    representative_name:string|null; phone:string|null; linked:boolean; settlement_verified:boolean;
    bank_name:string|null; account_last_four:string|null; current_legal:boolean; eligible:boolean; verified:boolean;
    zero_fee_pilot:boolean|null; commission_override:number|null; reinstatement_requirements:string[];
    changes_enabled:boolean;
    history:{decision:string;previous_status:string|null;reason:string|null;merchant_reason:string|null;created_at:string;admin_user_id:number}[];
};
export const operationalLabel = (value:string) => value==='AWAITING_ACTIVATION' ? 'Approved awaiting activation' : reviewLabel(value);
export function OperationalBadge({status}:{status:string}) {
    return <span className={'pv-review-status '+(status==='ACTIVE'?'verified':['SUSPENDED','REJECTED'].includes(status)?'failed':'pending')}>{operationalLabel(status)}</span>;
}

export default function MerchantLifecyclePanel({merchantId,compact=false, onChange}:{
    merchantId:number; compact?:boolean; onChange?:()=>void;
}) {
    const [data,setData] = useState<Lifecycle|null>(null);
    const [error,setError] = useState('');
    const [reason,setReason] = useState('');
    const [note,setNote] = useState('');
    const [key,setKey] = useState('');
    const [busy,setBusy] = useState(false);
    const [result,setResult] = useState('');
    const endpoint='/admin/merchants/'+merchantId+'/lifecycle';
    const reload=async (signal?:AbortSignal)=>{
        const response=await api.get<Lifecycle>(endpoint,{signal});
        if(!signal?.aborted) setData(response.data);
    };
    useEffect(()=>{
        setData(null);setError('');setResult('');setReason('');setNote('');setKey('');
        const abort=new AbortController();
        void reload(abort.signal).catch(()=>{if(!abort.signal.aborted) setError('Merchant lifecycle details are unavailable.');});
        return ()=>abort.abort();
    },[endpoint]);
    if(!data) return <p role={error?'alert':'status'}>{error || 'Loading merchant account status…'}</p>;
    const action=data.operational_status==='ACTIVE'?'suspend':data.operational_status==='SUSPENDED'?'reinstate':null;
    const title=action==='suspend'?'Suspend Merchant':'Reinstate Merchant';
    const blocked=action==='reinstate' && data.reinstatement_requirements.length>0;
    const linkedApproval = data.operational_status === 'PENDING' && data.linked;
    const commit=async ()=>{
        if(!action || busy || blocked || !data.changes_enabled || reason.trim().length<10 ||
            !window.confirm(`${title} for ${data.name}?`)) return;
        const operationKey=key || crypto.randomUUID();
        setKey(operationKey);setBusy(true);setError('');setResult('');
        try {
            await api.post(endpoint,{action,reason,internalNote:note,operationKey,confirm:true});
            setReason('');setNote('');setKey('');
            setResult(action==='suspend'?'Merchant suspended.':'Merchant reinstated.');
            if(onChange) onChange();
            await reload();
        } catch (error) {
            const failure=error as {response?:{data?:{message?:string}}};
            setError(failure.response?.data?.message || 'The decision could not be confirmed. Refresh the merchant status before retrying.');
        } finally {setBusy(false);}
    };
    return <div className={compact?'pv-merchant-lifecycle-compact':'pv-application-cards'}>
        {!compact && <>
            <section className="pv-review-card"><h2>Business information</h2><p>{data.name} · Merchant #{data.id}</p>
                <p>{data.representative_name || 'Representative unavailable'} · {data.phone || 'Phone unavailable'}</p></section>
            <section className="pv-review-card"><h2>Operational account status</h2><OperationalBadge status={data.operational_status} /></section>
            <section className="pv-review-card"><h2>Application approval</h2>
                {data.application_status ? <ReviewStatus status={data.application_status} /> : <p>No application in this environment.</p>}
                {data.application_id && <p className="mt-2"><Link to={'/admin/applications/'+data.application_id}>View Application</Link></p>}
            </section>
            <section className="pv-review-card"><h2>Settlement account status</h2>
                <p>{data.linked ? 'Existing provider linkage' : 'No provider linkage'}</p>
                <p>{data.bank_name || 'Bank unavailable'}{data.account_last_four ? ' · ••••'+data.account_last_four : ''}</p>
                <p>{data.settlement_verified ? 'Independent evidence matches the linked account.' : 'Matching independent evidence is unavailable.'}</p>
            </section>
            <section className="pv-review-card"><h2>Legal compliance</h2>
                <p>{data.current_legal?'Current legal agreements acknowledged':'Current acknowledgment required'}</p>
                <p>{data.eligible?'Eligibility current':'Current eligibility required'} · {data.verified?'Email verified':'Email verification required'}</p>
            </section>
            <section className="pv-review-card"><h2>Commission configuration</h2><p>{data.zero_fee_pilot?'Approved 0% pilot':
                data.commission_override!=null?`${data.commission_override/100}% approved override`:'Global commission policy'}</p></section>
        </>}
        <section className={compact?'pv-review-decision':'pv-review-card pv-review-decision'}><h2>Merchant account controls</h2>
            {compact && <p><OperationalBadge status={data.operational_status} /></p>}
            {!action && !linkedApproval && <p>Account actions become available once a merchant is active or suspended.</p>}
            {linkedApproval && (compact
                ? <p>Open merchant account details to review the existing settlement link for approval.</p>
                : <LegacyMerchantReviewPanel key={data.id} initialMerchant={data.id} onlyMerchant={data.id}
                    approveLabel="Approve and Activate Merchant"
                    approvalBlocked={!data.current_legal || !data.eligible || !data.verified}
                    onDecision={() => {
                        setResult('Merchant approval recorded.');
                        void reload().catch(() => setError('Approval was recorded. Refresh to see the latest merchant status.'));
                    }} />)}
            {action && <>
                {!data.changes_enabled && <p>Merchant lifecycle changes are disabled in this environment.</p>}
                {blocked && <ul className="pv-requirements">{data.reinstatement_requirements.map(requirement=><li key={requirement}>{requirement}</li>)}</ul>}
                {!blocked && data.changes_enabled && <>
                    <label>Merchant-facing reason<textarea className="form-control" value={reason} maxLength={500} disabled={busy}
                        onChange={event=>{setReason(event.target.value);setKey('');}} /></label>
                    <label>Internal administrative findings (optional)<textarea className="form-control" value={note} maxLength={1000} disabled={busy}
                        onChange={event=>{setNote(event.target.value);setKey('');}} /></label>
                </>}
                <button type="button" className={'btn '+(action==='suspend'?'btn-outline-danger':'btn-primary')}
                    disabled={!data.changes_enabled || blocked || reason.trim().length<10 || busy} onClick={()=>void commit()}>{title}</button>
            </>}
            {result && <p role="status">{result}</p>}
            {error && <p role="alert">{error}</p>}
            {compact && <p className="mt-2"><Link to={'/admin/merchants/'+data.id}>Open merchant account details</Link></p>}
        </section>
        {!compact && <section className="pv-review-card"><h2>Administrative history</h2>
            {data.history.length ? <ul>{data.history.map((event,index)=><li key={index}>
                {reviewLabel(event.decision)} · Administrator #{event.admin_user_id} · {new Date(event.created_at).toLocaleString()}
                {event.previous_status && <p>Previous state {event.previous_status}</p>}
                {event.merchant_reason && <p>Merchant explanation {event.merchant_reason}</p>}
                {event.reason && <p>Administrator note {event.reason}</p>}
            </li>)}</ul> : <p>No account decisions recorded.</p>}
        </section>}
    </div>;
}
