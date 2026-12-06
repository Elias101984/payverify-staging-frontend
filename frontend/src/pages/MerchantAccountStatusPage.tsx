import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import api from '../services/api';
import './PayVerifyOnboarding.css';

type Status = {suspension:{name:string;reason:string|null;suspended_at:string|null}|null;supportEmail:string|null};

export default function MerchantAccountStatusPage() {
    const {user,logout} = useAuth();
    const navigate = useNavigate();
    const [data,setData] = useState<Status|null>(null);
    const [revision,setRevision] = useState(0);
    const [loading,setLoading] = useState(true);
    const [error,setError] = useState('');
    useEffect(()=>{
        if (user?.role!=='merchant') return;
        const abort = new AbortController();
        setLoading(true);setError('');
        void api.get<Status>('/me/account-status',{signal:abort.signal}).then(({data:status})=>{
            if(!abort.signal.aborted) setData(status);
        }).catch(()=>{ if(!abort.signal.aborted) setError('Account status could not be refreshed.'); })
            .finally(()=>{ if(!abort.signal.aborted) setLoading(false); });
        return ()=>abort.abort();
    },[user?.role,revision]);
    if(user?.role!=='merchant' || (data && !data.suspension)) return <Navigate to="/dashboard" replace />;
    const suspension = data?.suspension;
    return <main className="pv-onboarding container py-5">
        <section>
            <p className="h5 mb-3">PayVerify</p>
            <h1>{suspension ? 'Account Temporarily Suspended' : 'Merchant account status'}</h1>
            {loading && <p role="status">Checking account status…</p>}
            {error && <p role="alert">{error}</p>}
            {suspension && <>
                <p className="fw-semibold">{suspension.name}</p>
                {suspension.suspended_at && <p>Suspended <time dateTime={suspension.suspended_at}>{new Date(suspension.suspended_at).toLocaleDateString()}</time></p>}
                {suspension.reason && <p>{suspension.reason}</p>}
                <p>New invoices, purchase orders, payment checkout and settlement changes are unavailable. You can access historical transactions, receipts and compliance settings.</p>
                <div className="d-flex flex-wrap gap-3 my-3">
                    <Link to="/transactions">Transaction history and receipts</Link>
                    <Link to="/profile#legal-agreements">Eligibility and legal agreements</Link>
                </div>
                {data.supportEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.supportEmail) &&
                    <p>Contact PayVerify support at <a href={'mailto:'+data.supportEmail}>{data.supportEmail}</a>.</p>}
            </>}
            <div className="d-flex flex-wrap gap-2">
                <button className="btn btn-primary" type="button" disabled={loading} onClick={()=>setRevision(value=>value+1)}>Refresh Status</button>
                <button className="btn btn-outline-light" type="button" onClick={()=>{logout();navigate('/login',{replace:true});}}>Sign Out</button>
            </div>
        </section>
    </main>;
}
