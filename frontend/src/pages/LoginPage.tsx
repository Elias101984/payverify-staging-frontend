import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import {
    faEnvelope,
    faEye,
    faEyeSlash,
    faLock,
} from '@fortawesome/free-solid-svg-icons';
import { useAuth } from '../contexts/AuthContext';

const TURNSTILE_SITE_KEY = String(
    import.meta.env.VITE_TURNSTILE_SITE_KEY ?? '',
);

const LoginPage: React.FC = () => {
    const { login, verifySignIn } = useAuth();
    const navigate = useNavigate();
    const location = useLocation();

    const from =
        (location.state as { from?: { pathname?: string } })?.from?.pathname ??
        '/dashboard';

    const captchaRef = useRef<HTMLDivElement>(null);
    const widgetIdRef = useRef<string | null>(null);
    const pollerRef = useRef<number | null>(null);

    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [captchaToken, setCaptchaToken] = useState('');
    const [turnstileReady, setTurnstileReady] = useState(false);
    const [showPassword, setShowPassword] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [challengeToken, setChallengeToken] = useState<string | null>(null);
    const [code, setCode] = useState('');
    const [needsEmailVerification, setNeedsEmailVerification] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!TURNSTILE_SITE_KEY) {
            setError('Security verification is not configured.');
            return;
        }

        let script = document.querySelector(
            'script[data-payverify-turnstile]',
        ) as HTMLScriptElement | null;

        if (!script) {
            script = document.createElement('script');
            script.src =
                'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
            script.async = true;
            script.defer = true;
            script.dataset.payverifyTurnstile = 'true';
            document.head.appendChild(script);
        }

        pollerRef.current = window.setInterval(() => {
            if (window.turnstile) {
                setTurnstileReady(true);

                if (pollerRef.current !== null) {
                    window.clearInterval(pollerRef.current);
                    pollerRef.current = null;
                }
            }
        }, 200);

        return () => {
            if (pollerRef.current !== null) {
                window.clearInterval(pollerRef.current);
                pollerRef.current = null;
            }
        };
    }, []);

    useEffect(() => {
        if (
            !turnstileReady ||
            !TURNSTILE_SITE_KEY ||
            !window.turnstile ||
            !captchaRef.current ||
            widgetIdRef.current
        ) {
            return;
        }

        widgetIdRef.current = window.turnstile.render(captchaRef.current, {
            sitekey: TURNSTILE_SITE_KEY,
            theme: 'dark',
                    appearance: 'interaction-only',
            callback: (token: string) => {
                setCaptchaToken(token);
                setError(null);
            },
            'expired-callback': () => setCaptchaToken(''),
            'error-callback': () => {
                setCaptchaToken('');
                setError('Security verification failed. Please try again.');
            },
        });

        return () => {
            if (widgetIdRef.current && window.turnstile) {
                window.turnstile.remove?.(widgetIdRef.current);
                widgetIdRef.current = null;
            }
        };
    }, [turnstileReady]);

    const resetCaptcha = () => {
        setCaptchaToken('');

        if (widgetIdRef.current && window.turnstile) {
            window.turnstile.reset(widgetIdRef.current);
        }
    };

    const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setError(null);

        setNeedsEmailVerification(false);
        if (!challengeToken && !captchaToken) {
            setError('Please complete the security verification.');
            return;
        }

        try {
            setSubmitting(true);
            if (challengeToken) {
                await verifySignIn(challengeToken, code);
            } else {
                const challenge = await login(email.trim(), password, captchaToken);
                if (challenge) {
                    setPassword('');
                    setChallengeToken(challenge);
                    resetCaptcha();
                    return;
                }
            }
            navigate(from, { replace: true });
        } catch (err: any) {
            setNeedsEmailVerification(err?.response?.data?.code === 'EMAIL_NOT_VERIFIED');
            setError(
                err?.response?.data?.message ||
                err?.message ||
                'Login failed. Please check your credentials.',
            );
            resetCaptcha();
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div className="pv-login-page">
            <div className="pv-login-card">
                <h1>PayVerify sign-in</h1>
                <p>Access your dashboard and tools.</p>

                <form onSubmit={handleSubmit}>
                    {needsEmailVerification && (
                        <Link to={'/verify-email?email=' + encodeURIComponent(email.trim())}>Verify your email</Link>
                    )}
                    <div hidden={Boolean(challengeToken)}>
                    <label htmlFor="email">Email</label>

                    <div className="pv-input">
                        <FontAwesomeIcon icon={faEnvelope} />
                        <input
                            id="email"
                            type="email"
                            value={email}
                            onChange={(event) => setEmail(event.target.value)}
                            placeholder="you@company.com"
                            autoComplete="email"
                            required={!challengeToken}
                        />
                    </div>

                    <label htmlFor="password">Password</label>

                    <div className="pv-input">
                        <FontAwesomeIcon icon={faLock} />
                        <input
                            id="password"
                            type={showPassword ? 'text' : 'password'}
                            value={password}
                            onChange={(event) => setPassword(event.target.value)}
                            placeholder="Enter your password"
                            autoComplete="current-password"
                            required={!challengeToken}
                        />

                        <button
                            type="button"
                            className="pv-eye-button"
                            onClick={() => setShowPassword((value) => !value)}
                            aria-label="Toggle password visibility"
                        >
                            <FontAwesomeIcon
                                icon={showPassword ? faEyeSlash : faEye}
                            />
                        </button>
                    </div>

                    <div className="pv-forgot">
                        <Link to="/forgot-password">Forgot Password?</Link>
                    </div>

                    <div className="pv-register-prompt">
                        <span>New merchant?</span>{' '}
                        <Link to="/register-user">Register your business</Link>
                    </div>

                    <div ref={captchaRef} className="pv-turnstile" />
                    </div>

                    {challengeToken && (
                        <>
                            <p>Enter the six-digit code sent to your verified email. It expires in 10 minutes.</p>
                            <label htmlFor="login-code">Sign-in code</label>
                            <div className="pv-input">
                                <input id="login-code" inputMode="numeric" autoComplete="one-time-code"
                                    value={code} onChange={event => setCode(event.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
                                    autoFocus required />
                            </div>
                            <button type="button" className="btn btn-link" disabled={submitting} onClick={() => {
                                setChallengeToken(null);
                                setCode('');
                                setError(null);
                                resetCaptcha();
                            }}>Start over to request a new code</button>
                        </>
                    )}

                    {error && <div className="pv-error">{error}</div>}

                    <button
                        type="submit"
                        className="pv-login-button"
                        disabled={submitting || (challengeToken ? code.length !== 6 : !captchaToken)}
                    >
                        {submitting ? 'Please wait…' : challengeToken ? 'Verify code' : 'Login'}
                    </button>
                </form>

                <div className="pv-trusted">Trusted by top banks</div>
            </div>

            <style>{`
        .pv-login-page {
          min-height: 100vh;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 40px 16px;
          background:
            radial-gradient(circle at top, rgba(45,110,255,.25), transparent 45%),
            linear-gradient(160deg, #050914, #0c1930 60%, #102d55);
        }

        .pv-login-card {
          width: 100%;
          max-width: 540px;
          padding: 42px;
          color: white;
          border: 1px solid rgba(255,255,255,.2);
          border-radius: 22px;
          background: rgba(25,34,52,.86);
          box-shadow: 0 25px 80px rgba(0,0,0,.45);
          backdrop-filter: blur(16px);
        }

        .pv-login-card h1 {
          margin: 0;
          text-align: center;
          font-size: 2.25rem;
          font-weight: 800;
        }

        .pv-login-card p {
          margin: 10px 0 30px;
          text-align: center;
          color: #b9c5d9;
        }

        .pv-login-card label {
          display: block;
          margin: 18px 0 7px;
          font-weight: 700;
        }

        .pv-input {
          display: flex;
          align-items: center;
          gap: 12px;
          padding: 0 14px;
          background: #f5f6f8;
          border-radius: 8px;
          color: #182235;
        }

        .pv-input input {
          width: 100%;
          padding: 14px 0;
          border: 0;
          outline: 0;
          background: transparent;
          color: #182235;
          font-size: 1rem;
        }

        .pv-eye-button {
          border: 0;
          background: transparent;
          color: #667085;
          cursor: pointer;
        }

        .pv-forgot {
          margin: 14px 0 10px;
          text-align: right;
        }

        .pv-forgot a,
        .pv-register-prompt a {
          color: #65a3ff;
          text-decoration: none;
        }

        .pv-register-prompt {
          margin: 0 0 18px;
          text-align: center;
          color: #b9c5d9;
          font-size: 14px;
        }

        .pv-register-prompt a {
          font-weight: 700;
        }

        .pv-turnstile {
          min-height: 70px;
          display: flex;
          justify-content: center;
          margin: 14px 0;
        }

        .pv-error {
          margin: 14px 0;
          padding: 12px;
          border-radius: 8px;
          background: #ffd6da;
          color: #842029;
        }

        .pv-login-button {
          width: 100%;
          margin-top: 12px;
          padding: 14px;
          border: 0;
          border-radius: 8px;
          background: #2875f5;
          color: white;
          font-size: 1.05rem;
          font-weight: 800;
          cursor: pointer;
        }

        .pv-login-button:disabled {
          cursor: not-allowed;
          opacity: .55;
        }

        .pv-trusted {
          margin-top: 25px;
          text-align: center;
          color: #aebbd0;
          font-size: .9rem;
        }
      `}</style>
        </div>
    );
};

export default LoginPage;
