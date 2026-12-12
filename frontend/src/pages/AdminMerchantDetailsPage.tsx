import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import MerchantLifecyclePanel from '../components/MerchantLifecyclePanel';

export default function AdminMerchantDetailsPage() {
    const {id}=useParams();
    const {user}=useAuth();
    const merchantId=Number(id);
    if(user?.role!=='admin') return <p>Access denied.</p>;
    if(!Number.isSafeInteger(merchantId) || merchantId<=0) return <p>Merchant not found.</p>;
    return <main className="pv-onboarding pv-application-detail">
        <header><Link to="/dashboard">Administrator dashboard</Link><h1>Merchant #{merchantId}</h1></header>
        <Link className="btn btn-outline-light mb-3" to={`/admin/merchants/${merchantId}/staff`}>Staff accounts</Link>
        <MerchantLifecyclePanel merchantId={merchantId}/>
    </main>;
}
