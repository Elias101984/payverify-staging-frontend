import { useState } from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faEnvelope } from '@fortawesome/free-solid-svg-icons';
import './VerifyEmailPage.css';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';

import { AUTH_API_BASE_URL as API_BASE } from '../services/api';

export default function VerifyEmailPage() {
    const [params] = useSearchParams();
    const navigate = useNavigate();
    const { setSession } = useAuth();

    const [email, setEmail] = useState(params.get('email') || '');
    const [otp, setOtp] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');

    async function request(path: string, body: object) {
        if (!API_BASE) {
            throw new Error('API address is not configured.');
        }

        const response = await fetch(`${API_BASE}/auth/${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.message || 'Request failed.');
        }

        return data;
    }

    async function verify(event: React.FormEvent) {
        event.preventDefault();
        setBusy(true);
        setError('');
        setMessage('');

        try {
            const data = await request('verify-email', {
                email: email.trim().toLowerCase(),
                otp,
            });

            if (data.signInRequired) {
                navigate('/login', { replace: true });
                return;
            }
            if (!data.token || !data.user) {
                throw new Error('The server did not return a login session.');
            }

            setSession(data.token, data.user);
            navigate('/dashboard', { replace: true });
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Verification failed.');
        } finally {
            setBusy(false);
        }
    }

    async function resend() {
        setBusy(true);
        setError('');
        setMessage('');

        try {
            const data = await request('resend-email-otp', {
                email: email.trim().toLowerCase(),
            });
            setMessage(data.message);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Unable to resend.');
        } finally {
            setBusy(false);
        }
    }

    return (
        <main className="pv-verify-page">
            <section className="pv-verify-card" aria-labelledby="pv-verify-title">
                <div className="pv-verify-icon" aria-hidden="true">
                    <FontAwesomeIcon icon={faEnvelope} />
                </div>
                <h1 id="pv-verify-title">Verify your email</h1>
                <p>Enter the six-digit code from your verification email.</p>

                <form onSubmit={verify} aria-busy={busy}>
                    <label htmlFor="verification-email">
                        Registered email
                    </label>
                    <input
                        id="verification-email"
                        className="pv-verify-input"
                        type="email"
                        value={email}
                        onChange={event => setEmail(event.target.value)}
                        disabled={busy}
                        autoComplete="email"
                        required
                    />

                    <label htmlFor="verification-code">
                        Verification code
                    </label>
                    <input
                        id="verification-code"
                        className="pv-verify-input pv-verify-code"
                        value={otp}
                        onChange={event =>
                            setOtp(event.target.value.replace(/\D/g, '').slice(0, 6))
                        }
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        pattern="[0-9]{6}"
                        maxLength={6}
                        disabled={busy}
                        required
                    />

                    {error && <div className="pv-verify-feedback pv-verify-error" role="alert">{error}</div>}
                    {message && <div className="pv-verify-feedback" role="status">{message}</div>}

                    <button
                        className="pv-verify-submit"
                        disabled={busy || otp.length !== 6}
                    >
                        {busy ? 'Please wait…' : 'Verify email'}
                    </button>

                    <button
                        type="button"
                        className="pv-verify-resend"
                        onClick={resend}
                        disabled={busy || !email.trim()}
                    >
                        Resend code
                    </button>
                </form>

                <Link className="pv-verify-back" to="/login">Back to login</Link>
            </section>
        </main>
    );
}