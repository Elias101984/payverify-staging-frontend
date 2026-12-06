import { useEffect, useState } from 'react';
import api from '../services/api';

type Eligibility = { minimumAge: number; eligibilityVersion: string; complete: boolean };

export default function MerchantEligibilityPanel({ onComplete }: { onComplete?: (complete: boolean) => void }) {
    const [status, setStatus] = useState<Eligibility | null>(null);
    const [age, setAge] = useState(false);
    const [authorized, setAuthorized] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [reload, setReload] = useState(0);

    useEffect(() => {
        let active = true;
        api.get<Eligibility>('/me/onboarding/eligibility').then(({ data }) => {
            if (!active) return;
            setStatus(data);
            setError('');
            onComplete?.(data.complete);
        }).catch(() => {
            if (active) setError('Unable to load eligibility.');
        });
        return () => { active = false; };
    }, [onComplete, reload]);

    const submit = async () => {
        if (!status || !age || !authorized || busy) return;
        setBusy(true);
        setError('');
        try {
            const { data } = await api.post<Eligibility>('/me/onboarding/eligibility', {
                eligibilityVersion: status.eligibilityVersion,
                ageEligibilityConfirmed: age,
                authorizedRepresentativeConfirmed: authorized
            });
            setStatus(data);
            onComplete?.(data.complete);
        } catch {
            setError('Unable to record eligibility. Refresh and try again.');
        } finally {
            setBusy(false);
        }
    };

    return <div>
        {error && <p role="alert">{error} <button type="button" disabled={busy} onClick={() => setReload(value => value + 1)}>Refresh</button></p>}
        {!status && !error && <p>Checking eligibility…</p>}
        {status?.complete && <p>Eligibility confirmed.</p>}
        {status && !status.complete && <>
            <label className="d-block">
                <input type="checkbox" checked={age} disabled={busy} onChange={event => setAge(event.target.checked)} />
                {' '}I am at least {status.minimumAge} years old.
            </label>
            <label className="d-block">
                <input type="checkbox" checked={authorized} disabled={busy} onChange={event => setAuthorized(event.target.checked)} />
                {' '}I am authorized to represent this business.
            </label>
            <button type="button" disabled={busy || !age || !authorized} onClick={() => void submit()}>Confirm eligibility</button>
        </>}
    </div>;
}
