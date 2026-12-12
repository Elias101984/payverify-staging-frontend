import React, { useEffect, useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import api from '../services/api';
const ProtectedRoute: React.FC<{children: React.ReactNode}> = ({children}) => {
 const {isAuthenticated,user} = useAuth();
 const location = useLocation();
 const [result,setResult] = useState<{key:string; allowed:boolean; suspended:boolean; error:boolean}|null>(null);
 const onboardingWizard = /^\/onboarding(?:\/step-[1-6])?\/?$/.test(location.pathname);
 const key = `${user?.id}:${onboardingWizard ? 'onboarding' : location.key}`;
 const check = isAuthenticated && user?.role === 'merchant' && location.pathname!=='/account-status';
 useEffect(() => { if (!check) return; let active=true; api.get('/me/onboarding').then(r=>{if(active)setResult({key,allowed:r.data.operationalAccess===true,suspended:r.data.suspended===true,error:false});}).catch(()=>{if(active)setResult({key,allowed:false,suspended:false,error:true});}); return ()=>{active=false;}; },[check,key]);
 if (!isAuthenticated) return <Navigate to="/login" replace state={{from:location}}/>;
 if (['merchant_sales','merchant_accounts'].includes(user?.role ?? '') && location.pathname !== '/staff') return <Navigate to="/staff" replace/>;
 if (check) {
  if(result?.key!==key) return <div role="status">Checking merchant access...</div>;
  if(result.error) return <div role="alert">Unable to confirm access. <button onClick={()=>window.location.reload()}>Retry</button></div>;
  if(result.suspended && !/^\/(transactions(?:\/[^/]+)?|profile)\/?$/.test(location.pathname)) {
   return <Navigate to="/account-status" replace/>;
  }
  if(!result.suspended && !result.allowed && !onboardingWizard && location.pathname !== '/onboarding/review') return <Navigate to="/onboarding" replace/>;
 }
 return <>{children}</>;
};
export default ProtectedRoute;
