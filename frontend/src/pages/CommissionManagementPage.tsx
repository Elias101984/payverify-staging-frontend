import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import api from '../services/api';
import './PayVerifySettings.css';

type Settings = { enabled: boolean; default_rate_bps: number; version: number | string; updated_at?: string };
type MerchantPolicy = { merchant_id: number; version: number | string; mode?: string; override_rate_bps?: number | null; override_approved?: boolean; zero_fee_pilot_approved?: boolean };
type AuditEvent = { id: number; action: string; merchant_id: number | null; reason: string; created_at: string; previous_value?: unknown; new_value?: unknown };
const errorText = (e: any) => e?.response?.data?.message || 'Request failed';
const percentage = (bps: number) => (bps / 100).toFixed(2) + '%';
export default function CommissionManagementPage() {
  const navigate = useNavigate();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [rate, setRate] = useState('1.00');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [audit, setAudit] = useState<AuditEvent[]>([]);
  const [merchantId, setMerchantId] = useState('');
  const [policy, setPolicy] = useState<MerchantPolicy | null>(null);
  const [mode, setMode] = useState('default');
  const [overrideRate, setOverrideRate] = useState('1.00');
  const [policyReason, setPolicyReason] = useState('');
  const load = async () => {
    const [s, a] = await Promise.all([api.get('/admin/commission/settings'), api.get('/admin/commission/audit?limit=30')]);
    setSettings(s.data); setEnabled(s.data.enabled); setRate((Number(s.data.default_rate_bps) / 100).toFixed(2));
    setAudit(Array.isArray(a.data) ? a.data : a.data?.events ?? []);
  };
  useEffect(() => { load().catch(e => toast.error(errorText(e))); }, []);
  const saveGlobal = async () => {
    if (!settings) return;
    const bps = Math.round(Number(rate) * 100);
    if (!Number.isSafeInteger(bps) || bps < 1 || bps >= 10000 || Number(rate) * 100 !== bps) return toast.error('Rate must be 0.01%–99.99% in 0.01% increments');
    if (reason.trim().length < 10 || reason.trim().length > 500) return toast.error('Enter a reason of 10–500 characters');
    if (settings.enabled === enabled && settings.default_rate_bps === bps) return toast.info('No changes to save');
    if (!window.confirm(`Save global commission ${enabled ? 'ON' : 'OFF'} at ${percentage(bps)}? This affects future checkouts.`)) return;
    setBusy(true);
    try { await api.put('/admin/commission/settings', { enabled, defaultRateBps: bps, expectedVersion: settings.version, reason }); toast.success('Global policy updated'); setReason(''); await load(); }
    catch(e) { toast.error(errorText(e)); } finally { setBusy(false); }
  };
  const loadMerchant = async () => {
    if (!/^[1-9]\d*$/.test(merchantId)) return toast.error('Enter a valid merchant ID');
    try { const { data } = await api.get(`/admin/commission/merchant-policy/${merchantId}`); setPolicy(data);
      setMode(data.zero_fee_pilot_approved ? 'pilot' : data.override_approved ? 'override' : 'default');
      setOverrideRate(((Number(data.override_rate_bps) || 100) / 100).toFixed(2));
    } catch(e) { toast.error(errorText(e)); }
  };
  const saveMerchant = async () => {
    if (!policy || String(policy.merchant_id) !== merchantId) return toast.error('Load the merchant policy before saving.');
    if (policyReason.trim().length < 10) return toast.error('Reason must be at least 10 characters');
    const bps = mode === 'override' ? Math.round(Number(overrideRate) * 100) : null;
    if (mode === 'override' && (bps === null || !Number.isSafeInteger(bps) || bps < 100 || bps >= 10000 || Number(overrideRate) * 100 !== bps)) return toast.error('Merchant override must be 1.00%–99.99%');
    if (!window.confirm('Update merchant commission policy?')) return;
    setBusy(true);
    try { await api.put(`/admin/commission/merchant-policy/${merchantId}`, { mode, rateBps: bps, reason: policyReason, expectedVersion: policy.version }); toast.success('Merchant policy updated'); setPolicyReason(''); await loadMerchant(); await load(); }
    catch(e) { toast.error(errorText(e)); } finally { setBusy(false); }
  };
  return <div className="pv-shell"><div className="pv-wrap">
    <header className="pv-hero"><div><div className="pv-eyebrow">PAYVERIFY / ADMIN CONTROL CENTER</div><h1>Commission Management</h1><p>Configure earnings policies with approval controls and a full audit trail.</p></div><button className="pv-ghost" onClick={() => navigate('/dashboard')}>← Dashboard</button></header>
    <div className="pv-statgrid"><div className="pv-stat"><span>Global policy</span><strong>{settings?.enabled ? 'Active' : 'Disabled'}</strong><small>Applies to future reservations</small></div><div className="pv-stat"><span>Default commission</span><strong>{settings ? percentage(settings.default_rate_bps) : '—'}</strong><small>Admin configurable</small></div><div className="pv-stat"><span>Policy version</span><strong>{settings?.version ?? '—'}</strong><small>Optimistic locking enabled</small></div></div>
    <section className="pv-panel"><div className="pv-sectionhead"><div><span className="pv-kicker">GLOBAL SETTINGS</span><h2>Commission policy</h2><p>One setting controls commission collection for all merchants. Approved merchant policies can override the rate.</p></div><span className={'pv-pill ' + (enabled ? 'pv-pill-on' : '')}>{enabled ? '● Enabled' : '○ Disabled'}</span></div>
      <div className="pv-formgrid"><label className="pv-toggleline"><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)}/><span className="pv-switch"/><span>Collect PayVerify commission</span></label><label className="pv-field">Default rate (%)<div className="pv-inputunit"><input type="number" min="0.01" max="99.99" step="0.01" value={rate} onChange={e => setRate(e.target.value)}/><span>%</span></div></label></div>
      <label className="pv-field">Reason for change<textarea rows={3} maxLength={500} value={reason} onChange={e => setReason(e.target.value)} placeholder="Explain the business reason for this change (minimum 10 characters)"/></label>
      <div className="pv-actionrow"><span>Changes are audited and do not rewrite historical payment snapshots.</span><button className="pv-primary" disabled={busy || !settings} onClick={saveGlobal}>{busy ? 'Saving…' : 'Save commission policy'}</button></div>
    </section>
    <section className="pv-panel"><div className="pv-sectionhead"><div><span className="pv-kicker">MERCHANT SETTINGS</span><h2>Merchant-specific policy</h2><p>Assign an approved override or a zero-fee pilot exception.</p></div></div>
      <div className="pv-lookup"><input aria-label="Merchant ID" placeholder="Enter merchant ID" value={merchantId} onChange={e => {setMerchantId(e.target.value);setPolicy(null);}}/><button className="pv-secondary" onClick={loadMerchant}>Load merchant</button></div>
      {policy && <div className="pv-merchantform"><div className="pv-formgrid"><label className="pv-field">Policy mode<select value={mode} onChange={e => setMode(e.target.value)}><option value="default">Use global default</option><option value="override">Custom commission</option><option value="pilot">Approved zero-fee pilot</option></select></label>{mode === 'override' && <label className="pv-field">Override rate (%)<input type="number" step="0.01" min="1" max="99.99" value={overrideRate} onChange={e => setOverrideRate(e.target.value)}/></label>}</div><label className="pv-field">Approval reason<textarea rows={2} value={policyReason} onChange={e => setPolicyReason(e.target.value)} placeholder="Why is this merchant policy being changed?"/></label><div className="pv-actionrow"><span>Merchant ID {merchantId} · Version {policy.version}</span><button className="pv-primary" disabled={busy} onClick={saveMerchant}>Save merchant policy</button></div></div>}
    </section>
    <section className="pv-panel"><div className="pv-sectionhead"><div><span className="pv-kicker">GOVERNANCE</span><h2>Policy audit history</h2><p>Recent administrative changes and recorded reasons.</p></div><button className="pv-secondary" onClick={() => load().catch(e => toast.error(errorText(e)))}>Refresh</button></div>
      <div className="pv-tablewrap"><table className="pv-table"><thead><tr><th>Timestamp</th><th>Action</th><th>Merchant</th><th>Reason</th></tr></thead><tbody>{audit.length ? audit.map((a, i) => <tr key={a.id ?? i}><td>{a.created_at ? new Date(a.created_at).toLocaleString() : '—'}</td><td>{a.action}</td><td>{a.merchant_id ?? 'Global'}</td><td>{a.reason}</td></tr>) : <tr><td colSpan={4} className="pv-empty">No policy changes recorded yet.</td></tr>}</tbody></table></div>
    </section>
  </div></div>;
}
