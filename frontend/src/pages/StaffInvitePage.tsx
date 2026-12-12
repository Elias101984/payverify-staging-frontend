import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import api from '../services/api';

export default function StaffInvitePage() {
    const { hash } = useLocation();
    const navigate = useNavigate();
    const [password, setPassword] = useState('');
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');
    const token = hash.slice(1);
    const valid = /^[0-9a-f]{64}$/.test(token);

    async function accept(event: FormEvent) {
        event.preventDefault();
        if (!valid || busy) return;
        setBusy(true);
        try {
            await api.post('/merchant-team/accept', { token, password });
            navigate('/login', { replace: true });
        } catch (error) {
            setMessage((error as { response?: { data?: { message?: string } } }).response?.data?.message
                || 'Unable to accept the invitation.');
        } finally {
            setBusy(false);
        }
    }

    return <main className="container py-4 text-light" style={{ maxWidth: 540 }}>
        <h1>Join your merchant team</h1>
        {valid ? <form onSubmit={accept}>
            <label className="form-label" htmlFor="staff-password">Choose a password</label>
            <input className="form-control mb-2" id="staff-password" type="password" required
                minLength={12} maxLength={72} autoComplete="new-password"
                value={password} onChange={event => setPassword(event.target.value)} />
            <p>Use at least 12 characters.</p>
            <button className="btn btn-primary" disabled={busy}>{busy ? 'Joining…' : 'Accept invitation'}</button>
        </form> : <p>This invitation link is incomplete.</p>}
        {message && <p role="alert">{message}</p>}
        <Link className="btn btn-link" to="/login">Back to sign in</Link>
    </main>;
}
