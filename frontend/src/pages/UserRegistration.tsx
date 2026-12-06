// src/pages/UserRegistration.tsx

import React, {
    useEffect,
    useRef,
    useState,
} from 'react';

import {
    Link,
    useNavigate,
} from 'react-router-dom';

import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';

import {
    faBuilding,
    faEnvelope,
    faLock,
    faEye,
    faEyeSlash,
} from '@fortawesome/free-solid-svg-icons';

import { registerUser } from '../services/api';

const TURNSTILE_SITE_KEY =
    (import.meta.env.VITE_TURNSTILE_SITE_KEY ?? '') as string;

/**
 * IMPORTANT:
 * Keep this declaration identical to LoginPage.tsx
 * and BankLoginPage.tsx.
 */
declare global {
    interface Window {
        turnstile?: {
            render: (
                element: HTMLElement,
                options: Record<string, any>
            ) => any;

            reset: (
                widgetId?: any
            ) => void;

            remove?: (
                widgetId: any
            ) => void;
        };

        __pvTurnstileLoaded?: () => void;
    }
}

const UserRegistration: React.FC = () => {
    const navigate = useNavigate();

    // -------------------------------------------------------------------------
    // Merchant / account fields
    // -------------------------------------------------------------------------

    const [businessName, setBusinessName] =
        useState('');

    const [representativeName, setRepresentativeName] = useState('');
    const [phone, setPhone] = useState('+234');

    const [email, setEmail] =
        useState('');

    const [password, setPassword] =
        useState('');

    const [confirm, setConfirm] =
        useState('');

    // -------------------------------------------------------------------------
    // UI state
    // -------------------------------------------------------------------------

    const [showPwd, setShowPwd] =
        useState(false);

    const [showPwd2, setShowPwd2] =
        useState(false);

    const [submitting, setSubmitting] =
        useState(false);

    const [error, setError] =
        useState<string | null>(null);

    const [ok, setOk] =
        useState(false);

    // -------------------------------------------------------------------------
    // Turnstile state
    // -------------------------------------------------------------------------

    const [ageEligibilityConfirmed, setAgeEligibilityConfirmed] =
        useState(false);

    const [
        authorizedRepresentativeConfirmed,
        setAuthorizedRepresentativeConfirmed
    ] = useState(false);

    const [captchaToken, setCaptchaToken] =
        useState<string | null>(null);

    const [turnstileReady, setTurnstileReady] =
        useState(false);

    const widgetContainerRef =
        useRef<HTMLDivElement | null>(null);

    const widgetIdRef =
        useRef<any>(null);

    // -------------------------------------------------------------------------
    // Load Cloudflare Turnstile
    // -------------------------------------------------------------------------

    useEffect(() => {
        if (!TURNSTILE_SITE_KEY) {
            console.error(
                '[Turnstile] Missing VITE_TURNSTILE_SITE_KEY.'
            );

            return;
        }

        if (window.turnstile) {
            setTurnstileReady(true);
            return;
        }

        window.__pvTurnstileLoaded = () => {
            setTurnstileReady(true);
        };

        const existingScript =
            document.querySelector<HTMLScriptElement>(
                'script[src^="https://challenges.cloudflare.com/turnstile/v0/api.js"]'
            );

        if (existingScript) {
            const interval =
                window.setInterval(() => {
                    if (window.turnstile) {
                        window.clearInterval(
                            interval
                        );

                        setTurnstileReady(
                            true
                        );
                    }
                }, 100);

            const timeout =
                window.setTimeout(() => {
                    window.clearInterval(
                        interval
                    );
                }, 10000);

            return () => {
                window.clearInterval(
                    interval
                );

                window.clearTimeout(
                    timeout
                );

                delete window.__pvTurnstileLoaded;
            };
        }

        const script =
            document.createElement(
                'script'
            );

        script.src =
            'https://challenges.cloudflare.com/turnstile/v0/api.js?onload=__pvTurnstileLoaded&render=explicit';

        script.async = true;
        script.defer = true;

        document.head.appendChild(
            script
        );

        return () => {
            delete window.__pvTurnstileLoaded;
        };
    }, []);

    // -------------------------------------------------------------------------
    // Render Cloudflare Turnstile
    // -------------------------------------------------------------------------

    useEffect(() => {
        if (!turnstileReady) return;
        if (!TURNSTILE_SITE_KEY) return;
        if (!window.turnstile) return;
        if (!widgetContainerRef.current) return;

        if (
            widgetIdRef.current !== null
        ) {
            return;
        }

        widgetIdRef.current =
            window.turnstile.render(
                widgetContainerRef.current,
                {
                    sitekey:
                        TURNSTILE_SITE_KEY,

                    theme: 'dark',

                    appearance: 'interaction-only',

                    callback: (
                        token: string
                    ) => {
                        setCaptchaToken(
                            token
                        );

                        setError(null);
                    },

                    'expired-callback':
                        () => {
                            setCaptchaToken(
                                null
                            );
                        },

                    'error-callback':
                        () => {
                            setCaptchaToken(
                                null
                            );

                            setError(
                                'Security verification failed. Please try again.'
                            );
                        },
                }
            );

        return () => {
            if (
                widgetIdRef.current !== null &&
                window.turnstile?.remove
            ) {
                try {
                    window.turnstile.remove(
                        widgetIdRef.current
                    );
                } catch {
                    // Widget may already be removed.
                }
            }

            widgetIdRef.current = null;
        };
    }, [turnstileReady]);

    // -------------------------------------------------------------------------
    // Reset Turnstile
    // -------------------------------------------------------------------------

    const resetTurnstile = () => {
        setCaptchaToken(null);

        if (
            window.turnstile &&
            widgetIdRef.current !== null
        ) {
            try {
                window.turnstile.reset(
                    widgetIdRef.current
                );
            } catch {
                // Ignore widget reset errors.
            }
        }
    };

    // -------------------------------------------------------------------------
    // Validation
    // -------------------------------------------------------------------------

    const validate =
        (): string | null => {
            const validName = (v: string) => v.trim().length >= 2 && v.trim().length <= 200 && !/[<>\u0000-\u001f\u007f-\u009f]/u.test(v);
            if (!validName(businessName) || !validName(representativeName)) return 'Enter valid business and representative names (2-200 characters).';
            if (!/^\+[1-9]\d{7,14}$/.test(phone.trim())) return 'Enter a valid international phone number.';
            if (email.length > 254) return 'Email is too long.';
            if (!email.trim()) {
                return 'Email is required.';
            }

            if (
                !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
                    email.trim()
                )
            ) {
                return 'Please enter a valid email address.';
            }

            if (!password) {
                return 'Password is required.';
            }

            if (Array.from(password).length < 15 || new TextEncoder().encode(password).length > 72) {
                return 'Password must contain at least 15 characters and at most 72 UTF-8 bytes.';
            }

            if (
                password !== confirm
            ) {
                return 'Passwords do not match.';
            }

            if (!TURNSTILE_SITE_KEY) {
                return 'Security verification is not configured.';
            }

            if (!captchaToken) {
                return 'Please complete the security verification.';
            }

            return null;
        };

    // -------------------------------------------------------------------------
    // Registration
    // -------------------------------------------------------------------------

    const onSubmit = async (
        event: React.FormEvent
    ) => {
        event.preventDefault();

        setError(null);
        setOk(false);

        if (
            !ageEligibilityConfirmed ||
            !authorizedRepresentativeConfirmed
        ) {
            setError(
                'Please confirm your age eligibility and authority to represent this business.'
            );
            return;
        }

        const validationError =
            validate();

        if (validationError) {
            setError(
                validationError
            );

            return;
        }

        // Already checked by validate().
        if (!captchaToken) {
            return;
        }

        try {
            setSubmitting(true);

            await registerUser({
                ageEligibilityConfirmed,
                authorizedRepresentativeConfirmed,
                eligibilityVersion: '1.0',
                name:
                    businessName.trim(),

                email:
                    email
                        .trim()
                        .toLowerCase(),

                password,

                representative_name: representativeName.trim(),
                phone: phone.trim(),
                captchaToken,
            });

            setOk(true);

navigate(
    `/verify-email?email=${encodeURIComponent(email.trim().toLowerCase())}`,
    { replace: true }
);

        } catch (err: any) {
            console.error(
                '[Registration] Registration failed',
                'Request failed'
            );

            setError(
                err?.response
                    ?.data
                    ?.message ||
                err?.message ||
                'Could not register your account.'
            );

            // Turnstile tokens are single-use.
            resetTurnstile();
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <>
            <div
                className="pv-auth-bg d-flex align-items-center justify-content-center py-5"
                style={{
                    minHeight: '100vh',
                }}
            >
                <div
                    className="container pv-registration-form"
                    style={{
                        maxWidth: 640,
                    }}
                >
                    <div className="card pv-glass shadow-lg">

                        <div className="card-body p-4 p-md-5">

                            <h1 className="pv-glossy-title text-center mb-2">
                                Create Merchant Account
                            </h1>

                            <p className="text-light-50 text-center mb-4">
                                Register your business to access PayVerify.
                            </p>

                            <form
                                className="row g-3"
                                onSubmit={
                                    onSubmit
                                }
                                noValidate
                            >
                                {/* BUSINESS NAME */}

                                <div className="col-12">
                                    <label
                                        htmlFor="business-name"
                                        className="form-label text-light fw-semibold"
                                    >
                                        Business Name
                                    </label>

                                    <div className="input-group">
                                        <span className="input-group-text">
                                            <FontAwesomeIcon
                                                icon={
                                                    faBuilding
                                                }
                                            />
                                        </span>

                                        <input
                                            id="business-name"
                                            type="text"
                                            className="form-control"
                                            placeholder="LB Vision Services"
                                            value={
                                                businessName
                                            }
                                            onChange={(
                                                event
                                            ) =>
                                                setBusinessName(
                                                    event
                                                        .target
                                                        .value
                                                )
                                            }
                                            autoComplete="organization" maxLength={200}
                                            disabled={
                                                submitting
                                            }
                                            required
                                        />
                                    </div>
                                </div>

                                <div className="col-12">
                                    <label htmlFor="representative-name" className="form-label text-light fw-semibold">Owner or authorized representative</label>
                                    <input id="representative-name" className="form-control" autoComplete="name" maxLength={200} value={representativeName} onChange={event => setRepresentativeName(event.target.value)} disabled={submitting} required />
                                    <small className="text-light-50">Bank details will be provided after email verification.</small>
                                </div>

                                <div className="col-12">
                                    <label htmlFor="merchant-phone" className="form-label text-light fw-semibold">Phone number</label>
                                    <input id="merchant-phone" type="tel" autoComplete="tel" className="form-control" value={phone} onChange={e => setPhone(e.target.value)} maxLength={16} required disabled={submitting} />
                                    <small className="text-light-50">Include country code, e.g. +2348012345678.</small>
                                </div>
                                {/* EMAIL */}

                                <div className="col-12">
                                    <label
                                        htmlFor="registration-email"
                                        className="form-label text-light fw-semibold"
                                    >
                                        Email
                                    </label>

                                    <div className="input-group">
                                        <span className="input-group-text">
                                            <FontAwesomeIcon
                                                icon={
                                                    faEnvelope
                                                }
                                            />
                                        </span>

                                        <input
                                            id="registration-email"
                                            type="email"
                                            className="form-control"
                                            placeholder="you@company.com"
                                            value={
                                                email
                                            }
                                            onChange={(
                                                event
                                            ) =>
                                                setEmail(
                                                    event
                                                        .target
                                                        .value
                                                )
                                            }
                                            autoComplete="email"
                                            disabled={
                                                submitting
                                            }
                                            required
                                        />
                                    </div>
                                </div>

                                {/* PASSWORD */}

                                <div className="col-12">
                                    <label
                                        htmlFor="registration-password"
                                        className="form-label text-light fw-semibold"
                                    >
                                        Password
                                    </label>

                                    <div className="input-group">
                                        <span className="input-group-text">
                                            <FontAwesomeIcon
                                                icon={
                                                    faLock
                                                }
                                            />
                                        </span>

                                        <input
                                            id="registration-password"
                                            type={
                                                showPwd
                                                    ? 'text'
                                                    : 'password'
                                            }
                                            className="form-control"
                                            placeholder="Create password"
                                            value={
                                                password
                                            }
                                            onChange={(
                                                event
                                            ) =>
                                                setPassword(
                                                    event
                                                        .target
                                                        .value
                                                )
                                            }
                                            autoComplete="new-password"
                                            disabled={
                                                submitting
                                            }
                                            required
                                        />

                                        <button
                                            type="button"
                                            className="btn btn-outline-secondary"
                                            onClick={() =>
                                                setShowPwd(
                                                    (
                                                        current
                                                    ) =>
                                                        !current
                                                )
                                            }
                                            disabled={
                                                submitting
                                            }
                                            aria-label={
                                                showPwd
                                                    ? 'Hide password'
                                                    : 'Show password'
                                            }
                                        >
                                            <FontAwesomeIcon
                                                icon={
                                                    showPwd
                                                        ? faEyeSlash
                                                        : faEye
                                                }
                                            />
                                        </button>
                                    </div>

                                    <small className="text-light-50">
                                        Minimum 15 characters (maximum 72 UTF-8 bytes).
                                    </small>
                                </div>

                                {/* CONFIRM PASSWORD */}

                                <div className="col-12">
                                    <label
                                        htmlFor="registration-confirm-password"
                                        className="form-label text-light fw-semibold"
                                    >
                                        Confirm Password
                                    </label>

                                    <div className="input-group">
                                        <span className="input-group-text">
                                            <FontAwesomeIcon
                                                icon={
                                                    faLock
                                                }
                                            />
                                        </span>

                                        <input
                                            id="registration-confirm-password"
                                            type={
                                                showPwd2
                                                    ? 'text'
                                                    : 'password'
                                            }
                                            className="form-control"
                                            placeholder="Re-enter password"
                                            value={
                                                confirm
                                            }
                                            onChange={(
                                                event
                                            ) =>
                                                setConfirm(
                                                    event
                                                        .target
                                                        .value
                                                )
                                            }
                                            autoComplete="new-password"
                                            disabled={
                                                submitting
                                            }
                                            required
                                        />

                                        <button
                                            type="button"
                                            className="btn btn-outline-secondary"
                                            onClick={() =>
                                                setShowPwd2(
                                                    (
                                                        current
                                                    ) =>
                                                        !current
                                                )
                                            }
                                            disabled={
                                                submitting
                                            }
                                            aria-label={
                                                showPwd2
                                                    ? 'Hide password'
                                                    : 'Show password'
                                            }
                                        >
                                            <FontAwesomeIcon
                                                icon={
                                                    showPwd2
                                                        ? faEyeSlash
                                                        : faEye
                                                }
                                            />
                                        </button>
                                    </div>
                                </div>

                                {/* PAYVERIFY MERCHANT ELIGIBILITY */}

<div className="col-12">
    <section
        aria-labelledby="pv-eligibility-title"
        style={{
            border: '1px solid rgba(128,128,128,.35)',
            borderRadius: 14,
            padding: 18
        }}
    >
        <div className="d-flex align-items-center gap-3 mb-3">
            <span style={{
                border: '2px solid currentColor',
                borderRadius: '50%',
                width: 48,
                height: 48,
                flexShrink: 0,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontWeight: 700
            }}>
                18+
            </span>

            <div>
                <strong id="pv-eligibility-title">
                    Merchant eligibility
                </strong>
                <div className="small">
                    You must be at least 18 years old
                    to register a PayVerify merchant account.
                </div>
            </div>
        </div>

        <label className="d-flex align-items-start gap-2 mb-3">
            <input
                type="checkbox"
                className="form-check-input flex-shrink-0"
                checked={ageEligibilityConfirmed}
                disabled={submitting || ok}
                required
                onChange={event =>
                    setAgeEligibilityConfirmed(
                        event.target.checked
                    )
                }
            />
            <span>
                I confirm that I am at least 18 years old.
            </span>
        </label>

        <label className="d-flex align-items-start gap-2">
            <input
                type="checkbox"
                className="form-check-input flex-shrink-0"
                checked={authorizedRepresentativeConfirmed}
                disabled={submitting || ok}
                required
                onChange={event =>
                    setAuthorizedRepresentativeConfirmed(
                        event.target.checked
                    )
                }
            />
            <span>
                I confirm that I am authorized to register
                and represent this business.
            </span>
        </label>

        <p className="small mt-3 mb-0">
            Registration is subject to verification
            and administrator approval.
        </p>
    </section>
</div>

{/* TURNSTILE */}

                                <div className="col-12">
                                    {!TURNSTILE_SITE_KEY ? (
                                        <div
                                            className="alert alert-danger mb-0"
                                            role="alert"
                                        >
                                            Security verification is currently unavailable.
                                        </div>
                                    ) : (
                                        <div
                                            ref={
                                                widgetContainerRef
                                            }
                                            className="d-flex justify-content-center"
                                        />
                                    )}
                                </div>

                                {/* ERROR */}

                                {error && (
                                    <div className="col-12">
                                        <div
                                            className="alert alert-danger mb-0"
                                            role="alert"
                                        >
                                            {error}
                                        </div>
                                    </div>
                                )}

                                {/* SUCCESS */}

                                {ok && (
                                    <div className="col-12">
                                        <div
                                            className="alert alert-success mb-0"
                                            role="status"
                                        >
                                            Account created! Redirecting to email verification…
                                        </div>
                                    </div>
                                )}

                                {/* ACTIONS */}

                                <div className="col-12 col-sm-6 d-grid">
                                    <button
                                        type="submit"
                                        className="btn btn-primary fw-bold"
                                        disabled={
                                            submitting ||
                                            ok ||
                                            !captchaToken ||
                                            !TURNSTILE_SITE_KEY ||
                                            !ageEligibilityConfirmed ||
                                            !authorizedRepresentativeConfirmed
                                        }
                                    >
                                        {submitting
                                            ? 'Creating Account…'
                                            : 'Create Account'}
                                    </button>
                                </div>

                                <div className="col-12 col-sm-6 d-grid">
                                    <button
                                        type="button"
                                        className="btn btn-outline-secondary fw-bold"
                                        onClick={() =>
                                            navigate(
                                                '/login'
                                            )
                                        }
                                        disabled={
                                            submitting
                                        }
                                    >
                                        Cancel
                                    </button>
                                </div>

                                <div className="col-12 text-center mt-2">
                                    <span className="text-light-50">
                                        Already have an account?{' '}
                                    </span>

                                    <Link
                                        to="/login"
                                        className="text-decoration-none fw-semibold"
                                    >
                                        Login
                                    </Link>
                                </div>
                            </form>
                        </div>
                    </div>
                </div>
            </div>

            <StyleBlock />
        </>
    );
};

const StyleBlock = () => (
    <style>{`
        .pv-auth-bg {
            background:
                radial-gradient(
                    1200px 420px at 50% 0%,
                    rgba(35,105,255,.20),
                    rgba(0,0,0,0) 55%
                ),
                linear-gradient(
                    180deg,
                    #05070b 0%,
                    #0a0f19 40%,
                    #0e1a2d 68%,
                    #0f2138 85%,
                    #0f243f 100%
                );

            box-shadow:
                inset 0 0 240px
                rgba(0,0,0,.70);
        }

        .pv-glass {
            border:
                1px solid
                rgba(255,255,255,.16);

            background:
                linear-gradient(
                    180deg,
                    rgba(5,10,20,.35),
                    rgba(5,10,20,.35)
                ),
                linear-gradient(
                    180deg,
                    rgba(255,255,255,.16),
                    rgba(255,255,255,.06)
                );

            backdrop-filter:
                blur(10px)
                saturate(140%);

            -webkit-backdrop-filter:
                blur(10px)
                saturate(140%);

            position: relative;

            border-radius: 18px;

            overflow: hidden;

            color: #eef5ff;
        }

        .pv-glass::before {
            content: "";

            position: absolute;

            inset: 0;

            background:
                linear-gradient(
                    to bottom,
                    rgba(255,255,255,.18),
                    rgba(255,255,255,0)
                    36%
                );

            pointer-events: none;

            mix-blend-mode: screen;
        }

        .pv-glossy-title {
            font-weight: 900;

            letter-spacing: -0.02em;

            line-height: 1.05;

            font-size:
                clamp(
                    1.75rem,
                    2.2vw + 1rem,
                    2.4rem
                );

            background:
                linear-gradient(
                    180deg,
                    #ffffff 0%,
                    #d7e7ff 58%,
                    #7fb4ff 100%
                );

            -webkit-background-clip:
                text;

            background-clip:
                text;

            color: transparent;
        }

        .form-label {
            font-weight: 800;

            color: #e9f2ff;
        }

        .form-control {
            font-weight: 700;

            background:
                rgba(
                    255,
                    255,
                    255,
                    .92
                );

            border:
                1px solid
                rgba(
                    255,
                    255,
                    255,
                    .35
                );
        }

        .input-group-text {
            background:
                rgba(
                    255,
                    255,
                    255,
                    .92
                );

            border:
                1px solid
                rgba(
                    255,
                    255,
                    255,
                    .35
                );

            font-weight: 700;
        }

        .text-light-50 {
            color:
                rgba(
                    233,
                    242,
                    255,
                    .80
                ) !important;
        }

        .btn.btn-primary {
            font-weight: 900;
        }

        @media (max-width: 576px) {
            .pv-auth-bg {
                padding-left: 12px;
                padding-right: 12px;
            }

            .pv-glass {
                border-radius: 14px;
            }
        }
    `}</style>
);

export default UserRegistration;
