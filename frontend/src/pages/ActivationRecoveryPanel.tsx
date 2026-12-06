import { useEffect, useState } from 'react';
import api from '../services/api';
import { useAuth } from '../contexts/AuthContext';

type Operation = {
    request_id: string;
    merchant_id: number;
    gateway_mode: 'test' | 'live';
    operation_status: string;
    request_status: string;
    account_last_four: string;
    provider_reference_recorded: boolean;
    updated_at: string;
};

const base = '/settlement-ownership/admin/activation-operations';

export default function ActivationRecoveryPanel() {
    const { user, token } = useAuth();
    const [rows, setRows] = useState<Operation[]>([]);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');
    const [providerCodes, setProviderCodes] = useState<Record<string, string>>({});
    const enabled = import.meta.env.PROD || import.meta.env.VITE_SETTLEMENT_ACTIVATION_TEST_ENABLED === 'true';
    const headers = { Authorization: `Bearer ${token}` };
    const refresh = async () => setRows((await api.get(base, { headers })).data);

    useEffect(() => {
        if (enabled && user?.role === 'admin' && token) {
            void refresh().catch(() => setMessage('Recovery queue unavailable.'));
        }
    }, [enabled, token, user?.role]);
    if (!enabled || user?.role !== 'admin') return null;

    const act = async (operation: Operation, action: string, field: string) => {
        if (busy || !window.confirm(`Confirm ${operation.gateway_mode} recovery action for ${operation.request_id}?`)) return;
        const providerCode = providerCodes[operation.request_id]?.trim();
        setBusy(true);
        setMessage('');
        try {
            await api.post(`${base}/${operation.request_id}/${action}`, {
                [field]: true, ...(providerCode && action === 'reconcile-live' ? { providerCode } : {})
            }, { headers });
            setMessage('Recovery action completed.');
        } catch {
            setMessage('Recovery could not be confirmed. Check the operation before proceeding.');
        } finally {
            try { await refresh(); } catch { setRows([]); setMessage('Queue refresh failed.'); }
            setBusy(false);
        }
    };

    return <section className="border rounded p-3 my-3">
        <h2>Settlement activation recovery</h2>
        <p role="status">{message}</p>
        <button disabled={busy} onClick={() => void refresh().catch(() => setMessage('Queue unavailable.'))}>Refresh recovery queue</button>
        {rows.map(operation => {
            const live = operation.gateway_mode === 'live';
            const status = operation.operation_status;
            const canReconcile = live
                ? ['DISPATCHED', 'RECONCILIATION_REQUIRED', 'PROVIDER_CONFIRMED'].includes(status)
                : status === 'RECONCILIATION_REQUIRED' && operation.provider_reference_recorded;
            return <article key={operation.request_id} className="border rounded p-2 my-2">
                <p>Merchant {operation.merchant_id} / ****{operation.account_last_four} / {operation.gateway_mode}</p>
                <p>{status} / {operation.request_status}</p>
                <p>Request {operation.request_id}</p>
                <p>Updated {operation.updated_at}</p>
                {status === 'RESERVED' && <button disabled={busy} onClick={() => void act(operation,
                    live ? 'cancel-live-reservation' : 'cancel-reservation', 'confirmCancellation')}>Cancel stale reservation</button>}
                {!live && status === 'DISPATCHED' && <button disabled={busy} onClick={() => void act(operation,
                    'flag-interrupted', 'confirmInterruption')}>Flag interrupted dispatch</button>}
                {canReconcile && live && !operation.provider_reference_recorded && <label>
                    Provider subaccount code (optional)
                    <input disabled={busy} value={providerCodes[operation.request_id] ?? ''} onChange={event =>
                        setProviderCodes(previous => ({ ...previous, [operation.request_id]: event.target.value }))} />
                </label>}
                {canReconcile && <button disabled={busy} onClick={() => void act(operation,
                    live ? 'reconcile-live' : 'reconcile', 'confirmReconciliation')}>Verify existing provider account</button>}
            </article>;
        })}
    </section>;
}
