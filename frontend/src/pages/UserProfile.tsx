import MerchantEligibilityPanel from './MerchantEligibilityPanel';
import MerchantLegalPanel from './MerchantLegalPanel';
import SettlementAccountPanel from './SettlementAccountPanel';
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import api from '../services/api';
import { toast } from 'react-toastify';
import './PayVerifySettings.css';
export default function UserProfile() {
  const { user, token } = useAuth(); const navigate = useNavigate();
  const { hash } = useLocation();
  const [settlementAvailable,setSettlementAvailable]=useState(false);
  useEffect(()=>{
    if(user?.role!=='merchant') return;
    const controller=new AbortController();
    setSettlementAvailable(false);
    void api.get('/me/onboarding',{signal:controller.signal}).then(response=>{
      if(!controller.signal.aborted) setSettlementAvailable(response.data.suspended!==true);
    }).catch(()=>{});
    return ()=>controller.abort();
  },[user?.id,user?.role]);
  useEffect(() => {
    if (hash === '#legal-agreements') document.getElementById('legal-agreements')?.scrollIntoView();
  }, [hash, user?.role]);
  const [currentPassword,setCurrentPassword]=useState('');const [newPassword,setNewPassword]=useState('');const [confirm,setConfirm]=useState('');const [saving,setSaving]=useState(false);
  const changePassword=async(e:React.FormEvent)=>{e.preventDefault();if(newPassword!==confirm)return toast.error('New passwords do not match');if(newPassword.length<8)return toast.error('New password must be at least 8 characters');
    try{setSaving(true);await api.post('/auth/change-password',{currentPassword,newPassword},{headers:{Authorization:`Bearer ${token}`}});toast.success('Password changed successfully');setCurrentPassword('');setNewPassword('');setConfirm('');}
    catch(err:any){toast.error(err?.response?.data?.message || 'Failed to change password');}finally{setSaving(false);}};
  return <div className="pv-shell"><div className="pv-wrap"><header className="pv-hero"><div><div className="pv-eyebrow">PAYVERIFY / ACCOUNT CENTER</div><h1>Profile & Security</h1><p>Your account identity and access settings, all in one place.</p></div><button className="pv-ghost" onClick={()=>navigate('/dashboard')}>← Dashboard</button></header>
    <div className="pv-profilegrid"><section className="pv-panel"><div className="pv-avatar">{(user?.email?.[0]||'P').toUpperCase()}</div><span className="pv-kicker">ACCOUNT DETAILS</span><h2 style={{marginTop:8}}>Your profile</h2><div className="pv-detail"><span>Email address</span><strong>{user?.email||'—'}</strong></div><div className="pv-detail"><span>Account role</span><strong>{user?.role||'—'}</strong></div><p className="pv-note" style={{marginTop:22}}>Your merchant business registration and settlement details are managed separately from login credentials. Verified business identifiers remain protected. Settlement accounts can be verified below.</p></section>
    <section className="pv-panel"><span className="pv-kicker">SECURITY</span><h2 style={{margin:'8px 0 10px'}}>Change password</h2><p style={{color:'#aabbd9',marginBottom:24}}>Use a strong password to protect your PayVerify account.</p><form onSubmit={changePassword}><label className="pv-field">Current password<input type="password" autoComplete="current-password" required value={currentPassword} onChange={e=>setCurrentPassword(e.target.value)}/></label><label className="pv-field">New password<input type="password" autoComplete="new-password" minLength={8} required value={newPassword} onChange={e=>setNewPassword(e.target.value)}/></label><label className="pv-field">Confirm new password<input type="password" autoComplete="new-password" minLength={8} required value={confirm} onChange={e=>setConfirm(e.target.value)}/></label><button className="pv-primary" type="submit" disabled={saving}>{saving?'Updating…':'Update password'}</button></form></section></div>
  {user?.role === 'merchant' && <>
    <section className="pv-panel"><h2>Merchant eligibility</h2><MerchantEligibilityPanel /></section>
    <section className="pv-panel" id="legal-agreements"><h2>Legal agreements</h2><MerchantLegalPanel /></section>
    {settlementAvailable && <SettlementAccountPanel />}
  </>}
  </div></div>;
}
