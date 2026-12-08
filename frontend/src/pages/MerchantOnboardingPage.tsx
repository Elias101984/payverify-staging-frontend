import { useEffect, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import api from '../services/api';
import MerchantEligibilityPanel from './MerchantEligibilityPanel';
import MerchantLegalPanel from './MerchantLegalPanel';
import SettlementAccountPanel from './SettlementAccountPanel';

type Merchant = {
    id: number;
    name: string;
    status: string;
    phone: string | null;
    representative: string | null;
    cacNumber: string | null;
    settlementConfigured: boolean;
};

type Status = {
    operationalAccess: boolean;
    merchants: Merchant[];
};

const steps = ['Business information', 'Eligibility', 'Legal agreements', 'Settlement account', 'Review details', 'Submit application'];

export default function MerchantOnboardingPage() {
    const { user, logout } = useAuth();
    const navigate = useNavigate();
    const { search } = useLocation();
    const { step } = useParams();
    const editRequested = new URLSearchParams(search).get('update') === '1';
    const stepPath = (number: number) => `/onboarding/step-${number}${search}`;
    const stepNumber = /^step-[1-6]$/.test(step ?? '') ? Number(step?.slice(-1)) : 0;
    const heading = useRef<HTMLHeadingElement>(null);

    useEffect(() => {
        heading.current?.focus();
        window.scrollTo(0, 0);
    }, [stepNumber]);

    const [settlement, setSettlement] = useState<{ bank?:string; lastFour?:string; ownership?:string; verification?:string } | null>(null);
    const [settlementReady, setSettlementReady] = useState(false);
    const [submitted, setSubmitted] = useState<string | null>(null);
    const loadApplication = async () => {
        const { data } = await api.get('/me/onboarding/application');
        setSettlement(data.settlement ?? null);
        setSettlementReady(data.settlement_ready === true);
        setSubmitted(data.application?.status ?? null);
    };

    const [status, setStatus] = useState<Status | null>(null);
    const [phone, setPhone] = useState('');
    const [representative, setRepresentative] = useState('');
    const [cacNumber, setCacNumber] = useState('');
    const [registered, setRegistered] = useState(false);
    const [saved, setSaved] = useState(false);
    const [eligibilityComplete, setEligibilityComplete] = useState(false);
    const [legalComplete, setLegalComplete] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const load = async () => {
        setError('');
        try {
            const response =
                await api.get<Status>('/me/onboarding');

            await loadApplication();

            const merchant = response.data.merchants[0];
            if (merchant?.status === 'pending' && response.data.merchants.length === 1) {
                const [eligibility, legal] = await Promise.allSettled([
                    api.get('/me/onboarding/eligibility'),
                    api.get('/me/onboarding/legal')
                ]);
                setEligibilityComplete(eligibility.status === 'fulfilled' && eligibility.value.data.complete === true);
                setLegalComplete(legal.status === 'fulfilled' && legal.value.data.available === true && legal.value.data.complete === true);
            }

            if (merchant) {
                setPhone(merchant.phone || '+234');
                setRepresentative(merchant.representative || '');
                setCacNumber(merchant.cacNumber || '');
                setRegistered(Boolean(merchant.cacNumber));

                // PAYVERIFY_PERSISTENT_ONBOARDING_V1
                const persistedPhone =
                    (merchant.phone || '').trim();

                const persistedRepresentative =
                    (merchant.representative || '').trim();

                const persistedCac =
                    (merchant.cacNumber || '').trim();

                const businessProfileComplete =
                    response.data.merchants.length === 1 &&
                    /^\+[1-9]\d{7,14}$/.test(persistedPhone) &&
                    persistedRepresentative.length >= 2 &&
                    persistedRepresentative.length <= 200 &&
                    persistedCac.length <= 50;

                setSaved(businessProfileComplete);
            }
            setStatus(response.data);
        } catch {
            setError('Unable to load your application.');
        }
    };

    useEffect(() => {
        if (user?.role === 'merchant') {
            void load();
        }
    }, [user?.id, user?.role]);

    const invalidate = () => {
        setSaved(false);
    };

    const saveBusiness = async () => {
        setError('');
        setSaved(false);

        if (!/^\+[1-9]\d{7,14}$/.test(phone.trim())) {
            setError('Enter a valid international phone number.');
            return;
        }

        if (representative.trim().length < 2) {
            setError('Enter your representative name.');
            return;
        }

        if (registered && !cacNumber.trim()) {
            setError('Enter your CAC or RC number.');
            return;
        }

        setBusy(true);

        try {
            await api.put('/me/onboarding/business', {
                phone: phone.trim(),
                representativeName: representative.trim(),
                cacNumber: registered
                    ? cacNumber.trim()
                    : null
            });

            setSaved(true);
            navigate(stepPath(2));

        } catch {
            setError('Unable to save your business profile.');
        } finally {
            setBusy(false);
        }
    };

    const submitApplication = async () => {
        if (busy) return;
        setBusy(true);
        setError('');
        try {
            await api.post('/me/onboarding/application');
            navigate('/onboarding/review', { replace: true });
        } catch (failure) {
            const err = failure as { response?: { data?: { message?: string } } };
            setError(err.response?.data?.message || 'Submission could not be confirmed. Refresh before retrying.');
        } finally { setBusy(false); }
    };

    if (user?.role !== 'merchant' ||
        status?.operationalAccess) {
        return <Navigate to="/dashboard" replace />;
    }

    if (submitted && !(editRequested && submitted === 'ADDITIONAL_INFORMATION_REQUIRED')) return <Navigate to="/onboarding/review" replace />;

    const merchant = status?.merchants[0];

    const editable =
        status?.merchants.length === 1 &&
        merchant?.status === 'pending';

    const completed = [saved, eligibilityComplete, legalComplete, settlementReady];
    const currentStep = completed.findIndex(done => !done);
    const availableStep = currentStep === -1 ? 5 : currentStep + 1;
    const canOpenSubmission = stepNumber === 6 && availableStep === 5 && !submitted;
    if (editable && (!stepNumber || (stepNumber > availableStep && !canOpenSubmission))) {
        return <Navigate to={stepPath(!stepNumber && editRequested ? 1 : availableStep)} replace />;
    }

    return (
        <main className="container pv-onboarding pv-onboarding-setup py-4">

            <div className="card shadow-sm p-4">

                <header className="pv-wizard-header">
                    <p>{editable ? `Merchant onboarding · Step ${stepNumber} of ${steps.length}` : 'Merchant onboarding'}</p>
                    <h1 ref={heading} tabIndex={-1}>{editable ? steps[stepNumber - 1] : 'Complete your PayVerify onboarding'}</h1>
                    {merchant && <p>{merchant.name}</p>}
                </header>

                {editable && <ol className="pv-onboarding-steps" aria-label="Onboarding progress">
                    {steps.map((step, index) => {
                        const done = Boolean(completed[index]) || (index === 4 && stepNumber === 6);
                        const current = index + 1 === stepNumber;
                        return <li key={step} className={done ? 'is-complete' : undefined}
                            aria-current={current ? 'step' : undefined}>
                            <span className="pv-onboarding-marker" aria-hidden="true">{done ? '✓' : index + 1}</span>
                            <span>{step}{done && <span className="visually-hidden"> completed</span>}
                                {current && <small>Current step</small>}</span>
                        </li>;
                    })}
                </ol>}

                {error && (
                    <div className="alert alert-danger"
                         role="alert">
                        {error}
                    </div>
                )}

                {!status && !error && (
                    <p>Loading application...</p>
                )}

                {status && !editable && <p>Onboarding requires a pending merchant profile.</p>}
                {editable && stepNumber === 1 && (
                    <section aria-label="Business information">
                    <fieldset disabled={busy}>

                        <label htmlFor="representative"
                               className="form-label">
                            Owner or authorized representative
                        </label>

                        <input
                            id="representative"
                            className="form-control mb-3"
                            value={representative}
                            maxLength={200}
                            onChange={e => {
                                setRepresentative(e.target.value);
                                invalidate();
                            }}
                        />

                        <label htmlFor="phone"
                               className="form-label">
                            Business contact phone
                        </label>

                        <input
                            id="phone"
                            type="tel"
                            className="form-control mb-3"
                            value={phone}
                            maxLength={16}
                            onChange={e => {
                                setPhone(e.target.value);
                                invalidate();
                            }}
                        />

                        <label htmlFor="registration"
                               className="form-label">
                            Business registration status
                        </label>

                        <select
                            id="registration"
                            className="form-select mb-3"
                            value={registered ? 'yes' : 'no'}
                            onChange={e => {
                                setRegistered(e.target.value === 'yes');
                                invalidate();
                            }}
                        >
                            <option value="no">
                                Not registered with CAC
                            </option>
                            <option value="yes">
                                Registered with CAC
                            </option>
                        </select>

                        {registered && (
                            <>
                                <label htmlFor="cac"
                                       className="form-label">
                                    CAC / RC number
                                </label>

                                <input
                                    id="cac"
                                    className="form-control mb-3"
                                    value={cacNumber}
                                    maxLength={50}
                                    onChange={e => {
                                        setCacNumber(e.target.value);
                                        invalidate();
                                    }}
                                />
                            </>
                        )}

                        <button
                            className="btn btn-primary w-100"
                            onClick={saveBusiness}
                        >
                            {busy ? 'Please wait...' :
                                'Save and continue'}
                        </button>

                    </fieldset></section>
                )}

                {/* PAYVERIFY_LEGAL_INTERFACE_V1 */}
                {editable && stepNumber === 2 && (
                    <section aria-label="Eligibility">
                        <MerchantEligibilityPanel onComplete={setEligibilityComplete} />
                    </section>
                )}

                {editable && stepNumber === 3 && (
                    <section aria-label="Legal agreements">
                        <MerchantLegalPanel key={user?.id} onComplete={setLegalComplete} />
                    </section>
                )}

                {editable && stepNumber === 4 && (
                    <div>
                        {merchant?.settlementConfigured && <dl><dt>Registered bank</dt><dd>{settlement?.bank || 'Unavailable'}</dd>
                            <dt>Account on file</dt><dd>{settlement?.lastFour ? '••••' + settlement.lastFour : 'Masked details unavailable'}</dd>
                            <dt>Verification</dt><dd>{settlement?.verification || 'Pending independent review'}</dd></dl>}
                        {merchant?.settlementConfigured && editRequested && <p>
                            If this is the business owner's personal account, enter the linked account details and submit evidence of ownership.
                        </p>}
                        {((merchant?.settlementConfigured && editRequested) || (!merchant?.settlementConfigured && !settlementReady)) &&
                            <SettlementAccountPanel onActivated={load} onEvidenceSaved={async () => {
                                await loadApplication();
                                navigate(stepPath(5));
                            }} />}
                        {!merchant?.settlementConfigured && settlementReady &&
                            <p>Settlement evidence saved{settlement?.lastFour ? ` for account ending in ${settlement.lastFour}` : ''}.</p>}
                    </div>
                )}

                {editable && stepNumber === 5 && <section aria-label="Application summary">
                    <dl className="pv-wizard-summary">
                        <dt>Business</dt><dd>{merchant?.name}</dd>
                        <dt>Representative</dt><dd>{representative}</dd>
                        <dt>Phone</dt><dd>{phone}</dd>
                        <dt>Eligibility and agreements</dt><dd>Complete</dd>
                        <dt>Settlement</dt><dd>{merchant?.settlementConfigured ? 'Existing account on file' : 'Verification evidence saved'}
                            {settlement?.bank ? ' · ' + settlement.bank : ''}{settlement?.lastFour ? ' · ••••' + settlement.lastFour : ''}</dd>
                        <dt>Ownership status</dt><dd>{settlement?.verification || 'Pending administrator verification'}</dd>
                        <dt>Outstanding requirements</dt><dd>Administrator review and any required activation</dd>
                    </dl>
                </section>}

                {editable && canOpenSubmission && <section aria-label="Submit application">
                    <p>Your business details and settlement information are ready to send for administrator review.</p>
                    <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void submitApplication()}>
                        {busy ? 'Submitting…' : 'Submit Application for Review'}
                    </button>
                </section>}

                {editable && stepNumber > 1 && <nav aria-label="Onboarding steps" className="pv-wizard-navigation">
                    <button type="button" className="btn btn-outline-light" disabled={busy}
                        onClick={() => navigate(stepPath(stepNumber - 1))}>Back</button>
                    {stepNumber < 5 && (stepNumber !== 4 || settlementReady) &&
                        <button type="button" className="btn btn-primary" disabled={!completed[stepNumber - 1] || busy}
                            onClick={() => navigate(stepPath(stepNumber + 1))}>Continue</button>}
                    {stepNumber === 5 && !submitted && <button type="button" className="btn btn-primary"
                        onClick={() => navigate(stepPath(6))}>Continue to submission</button>}
                </nav>}
                <div className="pv-wizard-utilities">
                    {submitted && <button type="button" className="btn btn-primary" onClick={() => navigate('/onboarding/review')}>Return to application</button>}
                    <button
                        className="btn btn-outline-primary"
                        disabled={busy}
                        onClick={load}
                    >
                        Refresh status
                    </button>

                    <button
                        className="btn btn-outline-secondary"
                        disabled={busy}
                        onClick={logout}
                    >
                        Log out
                    </button>
                </div>
            </div>
        </main>
    );
}
