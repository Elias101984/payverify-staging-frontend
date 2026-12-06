import { useEffect, useState } from 'react';
import api from '../services/api';

type LegalDocument = {
    id: string;
    document_type: string;
    version: string;
    content: string;
    content_hash: string;
    acknowledged: boolean;
};
type LegalStatus = { available: boolean; complete: boolean; documents: LegalDocument[] };

export default function MerchantLegalPanel({ onComplete }: { onComplete?: (complete: boolean) => void }) {
    const [status, setStatus] = useState<LegalStatus | null>(null);
    const [checked, setChecked] = useState<Record<string, boolean>>({});
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [reload, setReload] = useState(0);

    useEffect(() => {
        let active = true;
        onComplete?.(false);
        setStatus(null);
        setChecked({});
        setError('');
        api.get<LegalStatus>('/me/onboarding/legal').then(({ data }) => {
            if (!active) return;
            setStatus(data);
            onComplete?.(data.available && data.complete);
        }).catch(() => {
            if (active) setError('Unable to load legal agreements. Please retry.');
        });
        return () => { active = false; };
    }, [reload, onComplete]);

    const submit = async () => {
        if (!status?.available || status.documents.length !== 2 || !status.documents.every(d => d.acknowledged || checked[d.id]) || busy) return;
        setBusy(true);
        setError('');
        onComplete?.(false);
        try {
            await api.post('/me/onboarding/legal/acknowledge', {
                acknowledgments: status.documents.map(d => ({ documentId: d.id, contentHash: d.content_hash, accepted: true }))
            });
            setReload(n => n + 1);
        } catch (err: unknown) {
            const code = (err as { response?: { status?: number } })?.response?.status;
            if (code === 409) {
                setReload(n => n + 1);
            } else {
                setError('Unable to record acknowledgments. Please retry.');
            }
        } finally { setBusy(false); }
    };

    return <div>
        <p className="text-muted">Review the current agreements before continuing.</p>
        {error && <div className="alert alert-danger" role="alert">{error}</div>}
        {!status && !error && <p>Loading agreements...</p>}
        {status && !status.available && <div className="alert alert-warning">Required legal agreements are not yet available. Please try again later.</div>}
        {status?.available && status.documents.map(doc => <div className="border rounded p-3 mb-3" key={doc.id}>
            <details>
                <summary>{doc.document_type === 'terms_of_service' ? 'Terms of Service' : 'Privacy Policy'} — version {doc.version}</summary>
                <div className="mt-3 p-3 border rounded" tabIndex={0} role="region"
                    aria-label={doc.document_type === 'terms_of_service' ? 'Terms of Service text' : 'Privacy Policy text'}
                    style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 'min(28rem, 60vh)', overflowY: 'auto', lineHeight: 1.65 }}>
                    {doc.content}
                </div>
            </details>
            {doc.acknowledged ? <p className="mt-3 mb-0">Acknowledgment recorded.</p> : <label className="d-flex gap-2 align-items-start mt-3">
                <input type="checkbox" checked={Boolean(checked[doc.id])} disabled={busy} onChange={e => setChecked(prev => ({ ...prev, [doc.id]: e.target.checked }))} />
                <span>{doc.document_type === 'terms_of_service' ? 'I have read and agree to the Terms of Service.' : 'I acknowledge that I have read the Privacy Policy.'}</span>
            </label>}
        </div>)}
        {status?.complete && status.available ? <div className="alert alert-success">Legal acknowledgments recorded.</div> : status?.available && <button type="button" className="btn btn-primary w-100" disabled={busy || status.documents.length !== 2 || !status.documents.every(d => d.acknowledged || checked[d.id])} onClick={submit}>{busy ? 'Please wait...' : 'Accept and continue'}</button>}
        <button type="button" className="btn btn-outline-secondary mt-2" disabled={busy} onClick={() => setReload(n => n + 1)}>Refresh agreements</button>
    </div>;
}
