import { useEffect, useState } from 'react';
import api from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import './PayVerifySettings.css';

type Bank = {
    name: string;
    code: string;
};

type CurrentAccount = {
    businessName: string;
    bankName: string;
    maskedAccountNumber: string | null;
    settlementConfigured: boolean;
};

type Resolution = {
    resolved: boolean;
    accountName: string;
    businessNameMatch: boolean;
    requiresOwnershipReview: boolean;
};

export default function SettlementAccountPanel({ onActivated, onEvidenceSaved, reviewRequestId }: {
    onActivated?: () => Promise<void>;
    onEvidenceSaved?: () => Promise<void>;
    reviewRequestId?: string;
}) {
    const { token } = useAuth();

    const [current, setCurrent] = useState<CurrentAccount | null>(null);
    const [banks, setBanks] = useState<Bank[]>([]);
    const [bankSearch,setBankSearch] = useState('');
    const [resolutionAttempt,setResolutionAttempt] = useState(0);
    const [bankCode, setBankCode] = useState('');
    const [accountNumber, setAccountNumber] = useState('');
    const [ownership, setOwnership] = useState('business');
    const [result, setResult] = useState<Resolution | null>(null);
    const [loading, setLoading] = useState(false);
    const [loadError, setLoadError] = useState('');
    const [bankError, setBankError] = useState('');
    const [banksLoading, setBanksLoading] = useState(true);
    const [bankListAttempt, setBankListAttempt] = useState(0);
    const [mayRetry,setMayRetry] = useState(false);
    const [deferResolution, setDeferResolution] = useState(false);
    const [submittedAccountName, setSubmittedAccountName] = useState('');
    const [error, setError] = useState('');

    const base = '/merchants/settlement-account';

    const [document, setDocument] = useState<File | null>(null);
    const [submitting, setSubmitting] = useState(false);
    const [requests, setRequests] = useState<any[]>([]);
    const [notice, setNotice] = useState('');
    const [submissionError, setSubmissionError] = useState('');
    const [extraFiles, setExtraFiles] = useState<Record<string, File | undefined>>({});
    const resubmit = async (id: string) => {
        const file = extraFiles[id];
        if (!file || submitting) return;
        setSubmitting(true); setNotice('');
        try {
            const data = new FormData(); data.append('document', file);
            await api.post(`/settlement-ownership/merchant/requests/${id}/resubmit`, data, {
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'multipart/form-data' }, timeout: 120000
            });
            setExtraFiles(prev => ({...prev, [id]: undefined}));
            setNotice('Additional evidence received.');
            await refresh();
            await onEvidenceSaved?.();
        } catch { setNotice('Unable to confirm resubmission. Refresh history before retrying.'); }
        finally { setSubmitting(false); }
    };
    const refresh = async () => {
        const r = await api.get('/settlement-ownership/merchant/requests', { headers: { Authorization: `Bearer ${token}` } });
        setRequests(r.data);
    };
    const refreshAfterActivation = async () => {
        await refresh();
        if (onActivated) await onActivated();
        else {
            const account = await api.get<CurrentAccount>(base, { headers: { Authorization: `Bearer ${token}` } });
            setCurrent(account.data);
        }
    };
    useEffect(() => { if (token) void refresh().catch(() => setNotice('Request history unavailable.')); }, [token]);
    const needsEvidence = deferResolution || Boolean(result?.requiresOwnershipReview);
    const canSubmit = Boolean(deferResolution
        ? bankCode && /^\d{10}$/.test(accountNumber) && submittedAccountName.trim().length >= 2 && document
        : result?.resolved && (!needsEvidence || document));
    const submit = async () => {
        if (!canSubmit || submitting || loading) return;
        setSubmitting(true); setNotice('');
        setSubmissionError('');
        try {
            const data = new FormData();
            data.append('accountNumber', accountNumber); data.append('bankCode', bankCode);
            data.append('ownership', ownership);
            if (needsEvidence && document) data.append('document', document);
            if (deferResolution) {
                data.append('deferResolution', 'true');
                data.append('submittedAccountName', submittedAccountName.trim());
            }
            const submitted = await api.post('/settlement-ownership/merchant/requests', data, { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'multipart/form-data' }, timeout: 120000 });
            setDocument(null); setNotice(submitted.data.verificationPending
                ? 'Settlement details saved. Paystack verification is pending.'
                : onEvidenceSaved ? 'Settlement evidence saved. Review and submit your application to continue.' : 'Settlement request sent for review.');
            if (onEvidenceSaved) {
                await onEvidenceSaved();
            } else {
                await refresh().catch(() => setNotice('Request saved. Refresh history to see the latest status.'));
            }
        } catch (e: any) {
            if (e?.response?.data?.code === 'BANK_RESOLUTION_TEMPORARILY_UNAVAILABLE') {
                setResult(null);
                setError(e.response.data.message);
                setMayRetry(true);
            }
            setSubmissionError(e?.response?.data?.message || 'Unable to confirm the result. Refresh your status before retrying.');
        }
        finally { setSubmitting(false); }
    };

    useEffect(() => {
        if (!token) return;

        const controller = new AbortController();
        setLoadError('');
        void api.get<CurrentAccount>(base, { signal: controller.signal }).then(({ data }) => {
            if (!controller.signal.aborted) setCurrent(data);
        }).catch(() => {
            if (!controller.signal.aborted) setLoadError('Unable to load the current settlement account.');
        });
        return () => controller.abort();
    }, [token]);

    useEffect(() => {
        if (!token) return;
        const controller = new AbortController();
        setBanksLoading(true);
        setBankError('');
        void api.get<Bank[]>(`${base}/banks`, { signal: controller.signal }).then(({ data }) => {
            if (controller.signal.aborted) return;
            if (!Array.isArray(data) || !data.length) throw new Error('Empty bank list');
            setBanks(data);
        }).catch(error => {
            if (!controller.signal.aborted) {
                setBankError(error?.response?.data?.message || 'Unable to load the Paystack bank list.');
            }
        }).finally(() => {
            if (!controller.signal.aborted) setBanksLoading(false);
        });
        return () => controller.abort();
    }, [token, bankListAttempt]);

    useEffect(() => {
        setResult(null); setDocument(null);
        setError('');
        setMayRetry(false);
        setLoading(false);

        if (!token || !bankCode || accountNumber.length !== 10 || deferResolution) {
            return;
        }

        let active = true;
        const controller = new AbortController();

        const timer = window.setTimeout(async () => {
            setLoading(true);

            try {
                const response = await api.post(
                    `${base}/resolve`,
                    { bankCode, accountNumber, ownership },
                    {
                        headers: {
                            Authorization: `Bearer ${token}`
                        },
                        signal: controller.signal
                    }
                );

                if (active) setResult(response.data);
            } catch (err: any) {
                if (active) {
                    const status = err?.response?.status;
                    setMayRetry(!status || status === 429 || status >= 500);
                    setError(
                        err?.response?.data?.message ||
                        'Unable to verify account.'
                    );
                }
            } finally {
                if (active) setLoading(false);
            }
        }, 750);

        return () => {
            active = false;
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [token, bankCode, accountNumber, ownership, resolutionAttempt, deferResolution]);

    const search = bankSearch.trim().toLowerCase();
    const visibleBanks = banks.filter(bank => bank.name.toLowerCase().includes(search) || bank.code === bankCode ||
        (bank.code === '058' && ['gtbank', 'gtb', 'gtco'].includes(search.replace(/[\s.-]/g, ''))));
    const reviewedAccount = requests.find(request => request.id === reviewRequestId &&
        ['APPROVED', 'SIMULATED_ACTIVATED', 'ACTIVATED'].includes(request.status));
    const reviewedCode = reviewedAccount?.bank_code;
    const reviewedBank = banks.find(bank => bank.code === reviewedCode)?.name ??
        (reviewedCode === '058' ? 'Guaranty Trust Bank' : reviewedCode && `Bank code ${reviewedCode}`);
    const settlementStatus = reviewedAccount?.status === 'SIMULATED_ACTIVATED' ? 'Local test completed'
        : reviewedAccount?.status === 'APPROVED' ? 'Approved, awaiting activation'
        : reviewedAccount?.status === 'ACTIVATED' ? 'Activated'
        : current?.settlementConfigured ? 'Configured' : 'Not configured';
    const settlementCard = `pv-detail${reviewedAccount || current?.settlementConfigured ? ' pv-settlement-confirmed' : ''}`;

    return (
        <section className="pv-panel" style={{ marginTop: 24 }}>
            <span className="pv-kicker">BANKING & SETTLEMENTS</span>
            <h2>Settlement Account</h2>
            <p className="pv-note">
                Manage where your business receives payments.
            </p>

            {loadError && <p role="alert">{loadError}</p>}

            {current && (
                <div className="pv-settlement-summary">
                    <div className="pv-detail">
                        <span>Registered business</span>
                        <strong>{current.businessName}</strong>
                    </div>
                    <div className={settlementCard}>
                        <span>{reviewedAccount ? 'Settlement bank' : 'Current bank'}</span>
                        <strong>{(reviewedAccount?.status === 'ACTIVATED' && current.bankName) || reviewedBank || current.bankName || 'Not configured'}</strong>
                    </div>
                    <div className={settlementCard}>
                        <span>{reviewedAccount ? 'Settlement account number' : 'Active account number'}</span>
                        <strong>
                            {reviewedAccount ? `****${reviewedAccount.account_last_four}` : current.maskedAccountNumber || 'Not configured'}
                        </strong>
                    </div>
                    <div className={settlementCard}>
                        <span>Settlement configuration</span>
                        <strong>{settlementStatus}</strong>
                    </div>
                </div>
            )}

            {!reviewRequestId && <>
            <h3 style={{ marginTop: 24 }}>Verify a new account</h3>
            <p className="pv-note">Choose your bank and enter the 10-digit account number. Paystack will return the account holder’s name.</p>

            <label className="pv-field">
                Account ownership
                <select
                    disabled={submitting}
                    value={ownership}
                    onChange={e => {
                        setResult(null); setDocument(null);
                        setOwnership(e.target.value);
                    }}
                    style={{ padding: 12, width: '100%' }}
                >
                    <option value="business">Registered business account</option>
                    <option value="personal">Business owner's personal account</option>
                </select>
            </label>

            <label className="pv-field">Search banks
                <input value={bankSearch} onChange={event=>setBankSearch(event.target.value)} disabled={submitting || !banks.length} />
            </label>
            <label className="pv-field">
                Select bank
                <select
                    disabled={submitting || !banks.length}
                    value={bankCode}
                    onChange={e => {
                        setResult(null); setDocument(null);
                        setBankCode(e.target.value);
                    }}
                    style={{ padding: 12, width: '100%' }}
                >
                    <option value="">{banksLoading ? 'Loading Paystack banks…' : bankError && !banks.length
                        ? 'Bank list unavailable' : visibleBanks.length ? 'Choose your bank' : 'No matching banks'}</option>
                    {visibleBanks.map(bank => (
                        <option key={bank.code} value={bank.code}>
                            {bank.name}
                        </option>
                    ))}
                </select>
            </label>
            {bankError && <div role="alert">{bankError}{' '}
                <button type="button" onClick={() => setBankListAttempt(attempt => attempt + 1)}>Retry bank list</button>
            </div>}

            <label className="pv-field">
                Account number
                <input
                    inputMode="numeric"
                    maxLength={10}
                    disabled={submitting}
                    value={accountNumber}
                    placeholder="Enter 10-digit account number"
                    onChange={e => {
                        setResult(null); setDocument(null);
                        setAccountNumber(
                            e.target.value.replace(/\D/g, '').slice(0, 10)
                        );
                    }}
                />
            </label>

            <label className="pv-field">
                <span><input type="checkbox" className="w-auto me-2" checked={deferResolution} disabled={submitting}
                    onChange={event => setDeferResolution(event.target.checked)} /> Enter account holder name manually</span>
            </label>
            <label className="pv-field">
                {deferResolution ? 'Account holder name' : 'Account holder (resolved by Paystack)'}
                <input
                    readOnly={!deferResolution}
                    disabled={submitting}
                    maxLength={200}
                    value={deferResolution ? submittedAccountName : result?.accountName || ''}
                    onChange={event => setSubmittedAccountName(event.target.value)}
                    placeholder={deferResolution ? 'Enter the name as shown on the bank account' : loading
                        ? 'Verifying account...'
                        : 'Account name appears automatically'}
                />
            </label>

            {loading && <p>Verifying with Paystack...</p>}
            {error && <div role="alert" style={{ color: '#fca5a5' }}>{error}
                {mayRetry && <button type="button" onClick={()=>setResolutionAttempt(n=>n+1)}>Retry account verification</button>}</div>}
            {deferResolution && <p className="pv-note">Upload ownership evidence to submit for review. Paystack must verify the account before approval.</p>}

            {result && (
                <div role="status" style={{
                    padding: 16,
                    borderRadius: 12,
                    background: '#203454'
                }}>
                    <strong style={{ color: '#86efac' }}>
                        Account resolved successfully
                    </strong>
                    <p>
                        {result.businessNameMatch
                            ? 'Account name matches your registered business name.'
                            : 'Additional ownership verification is required.'}
                    </p>
                </div>
            )}

            {needsEvidence && (
                <p className="pv-note">
                    Documented proof of business and account ownership is required.
                </p>
            )}

            {needsEvidence && (<label className="pv-field">Ownership evidence (JPEG/PNG, maximum 10 MB)
                <input type="file" accept="image/jpeg,image/png" disabled={submitting} onChange={e => {
                    const f = e.target.files?.[0];
                    if (!f || !['image/jpeg','image/png'].includes(f.type) || f.size > 10485760) { setDocument(null); setNotice('Select a JPEG or PNG up to 10 MB.'); return; }
                    setDocument(f); setNotice('');
                }} />
            </label>)}

            {result?.resolved && !result.requiresOwnershipReview && (
                <p role="status">
                    No additional ownership documents are required
                    for this submission. Account review is still required.
                </p>
            )}

            <button
                className="pv-primary"
                type="button"
                disabled={!canSubmit || submitting || loading}
                onClick={submit}
                style={{ marginTop: 16 }}
            >
                {submitting ? 'Submitting...' : onEvidenceSaved ? 'Confirm and continue' : 'Submit settlement request'}
            </button>

            {submissionError && <p role="alert" className="mt-2">{submissionError}</p>}
            <h3>Request history</h3>
            </>}
            {notice && <p role="status">{notice}</p>}
            <button type="button" onClick={() => void refresh().catch(() => setNotice('Request history unavailable.'))}>Refresh</button>
            {requests.filter(r => !reviewRequestId || r.id === reviewRequestId).map(r => <div key={r.id} className="pv-detail" style={{display:'block'}}>
                <p>****{r.account_last_four} — {r.status}</p>
                {r.review_reason && <p>Review reason: {r.review_reason}</p>}
{r.status === 'APPROVED' && r.live_activation_available && <PaystackActivation mode="live" requestId={r.id} token={token} onDone={refreshAfterActivation} />}
{r.status === 'APPROVED' && import.meta.env.DEV && (import.meta.env.VITE_SETTLEMENT_ACTIVATION_TEST_ENABLED === 'true' ? <PaystackActivation mode="test" requestId={r.id} token={token} onDone={refreshAfterActivation} /> : <MockActivation requestId={r.id} token={token} onDone={refreshAfterActivation} />)}
{r.status === 'ACTIVATED' && <p role="status">Settlement account activated.</p>}
{r.status === 'ACTIVATION_PENDING' && <p role="status">Activation pending. Do not retry provisioning.</p>}
{r.status === 'RECONCILIATION_REQUIRED' && <p role="alert">Activation requires reconciliation by an administrator. Do not retry.</p>}
{r.status === 'ACTIVATION_FAILED' && <p role="alert">Activation failed. Contact an administrator before further action.</p>}
                {r.status === 'SIMULATED_ACTIVATED' && <p>Local test or simulation completed. Live settlement account unchanged.</p>}
                {r.status === 'ADDITIONAL_INFORMATION_REQUIRED' && <>
                    <label>Additional evidence (JPEG/PNG, maximum 10 MB)
                        <input type="file" accept="image/jpeg,image/png" disabled={submitting} onChange={e => {
                            const f = e.target.files?.[0];
                            const valid = f && ['image/jpeg','image/png'].includes(f.type) && f.size > 0 && f.size <= 10485760;
                            setExtraFiles(prev => ({...prev, [r.id]: valid ? f : undefined}));
                            if (!valid) setNotice('Select a valid JPEG or PNG up to 10 MB.');
                        }}/>
                    </label>
                    <button type="button" disabled={submitting || !extraFiles[r.id]} onClick={() => void resubmit(r.id)}>Resubmit evidence</button>
                </>}
            </div>)}
            <p className="pv-note">Your existing settlement account remains unchanged until activation.</p>
        </section>
    );
}


function MockActivation({requestId,token,onDone}:{requestId:string;token:string|null|undefined;onDone:()=>Promise<void>}) {
    const [password,setPassword] = useState('');
    const [busy,setBusy] = useState(false);
    const [message,setMessage] = useState('');
    const activate = async () => {
        if (busy || !password || !token) return;
        setBusy(true); setMessage('');
        try {
            await api.post(`/settlement-ownership/merchant/requests/${requestId}/activate-mock`,{password},{headers:{Authorization:`Bearer ${token}`}});
            setMessage('Simulation complete. Live account unchanged.');
            await onDone();
        } catch { setMessage('Activation or refresh failed. Check request history before retrying.'); }
        finally { setPassword(''); setBusy(false); }
    };
    return <div><p>Local simulation only. No real banking details will change.</p><label>Confirm your password<input type="password" autoComplete="current-password" value={password} disabled={busy} onChange={e=>setPassword(e.target.value)}/></label><button type="button" disabled={busy||!password} onClick={()=>void activate()}>Simulate activation</button><p role="status">{message}</p></div>;
}


// PAYVERIFY_TEST_ACTIVATION_UI_V1
function PaystackActivation({mode,requestId,token,onDone}:{mode:'live'|'test';requestId:string;token:string|null|undefined;onDone:()=>Promise<void>}) {
    const live = mode === 'live';
    const [password,setPassword] = useState('');
    const [confirmed,setConfirmed] = useState(false);
    const [busy,setBusy] = useState(false);
    const [attempted,setAttempted] = useState(false);
    const [message,setMessage] = useState('');
    const activate = async () => {
        if (busy || attempted || !password || !token || !confirmed) return;
        setBusy(true); setAttempted(true); setMessage('');
        try {
            await api.post(`/settlement-ownership/merchant/requests/${requestId}/activate-${mode}`, {password,[live ? 'confirmLiveActivation' : 'confirmTestActivation']:true}, {headers:{Authorization:`Bearer ${token}`}});
            setMessage(live ? 'Settlement account activated.' : 'Paystack test activation confirmed.');
        } catch {
            setMessage('Activation not confirmed. Check request history and contact an administrator before retrying.');
        } finally {
            setPassword(''); setConfirmed(false);
            try { await onDone(); } catch { setMessage(previous => previous + ' Request history refresh failed.'); }
            setBusy(false);
        }
    };
    return <div><p>{live ? 'Once verified, this account will receive new payments.' : 'Paystack test mode only.'}</p>
        <label>Confirm your password<input type="password" autoComplete="current-password" value={password} disabled={busy||attempted} onChange={e=>setPassword(e.target.value)}/></label>
        <label><input type="checkbox" checked={confirmed} disabled={busy||attempted} onChange={e=>setConfirmed(e.target.checked)}/> {live ? 'I authorize this account for live settlement.' : 'I authorize test-mode subaccount provisioning.'}</label>
        <button type="button" disabled={busy||attempted||!password||!confirmed||!token} onClick={()=>void activate()}>{busy ? 'Verifying activation…' : live ? 'Activate live settlement' : 'Activate with Paystack (test only)'}</button>
        <p role="status">{message}</p></div>;
}
