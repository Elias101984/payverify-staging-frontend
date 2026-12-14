import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import CreatePurchaseOrderModal from '../components/CreatePurchaseOrderModal';
import PaymentRequestModal from '../components/PaymentRequestModal';
import { useAuth } from '../contexts/AuthContext';
import api from '../services/api';
import './MerchantTeamPage.css';

type Order = {
    id: number; reference: string; total: string; status: string; createdAt: string;
    creator: string | null; collector: string | null; collectionStartedAt: string | null;
    paidAt: string | null; paymentStatus: string | null; paymentReference: string | null;
};
type Report = {
    enabled?: boolean; orders: Order[]; page: number; hasMore: boolean;
    members?: { id: number; email: string; role: string; active: boolean }[];
    events?: { id: number; email: string; action: string; occurredAt: string; orderId: string | null;
        active: string | null; enabled: string | null; staffEmail: string | null }[];
    sessions?: { email: string; signedInAt: string; lastSeenAt: string; expiresAt: string; endedAt: string | null; reason: string | null }[];
};

const time = (value: string | null) => value ? new Date(value).toLocaleString() : '—';
const money = new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN' });
const activityLabels: Record<string, string> = {
    ORDER_PAYMENT_REQUEST_OPENED: 'Opened payment request',
    MERCHANT_STAFF_ACCESS_CHANGED: 'Changed team access',
    MERCHANT_STAFF_MEMBER_CHANGED: 'Changed staff access',
    MERCHANT_STAFF_INVITED: 'Sent staff invitation',
};
const roleLabel = (role: string) => role === 'merchant_sales' ? 'Sales' : 'Accounts';

export default function MerchantTeamPage() {
    const { user, logout } = useAuth();
    const { merchantId } = useParams();
    const admin = user?.role === 'admin' && !!merchantId;
    const owner = user?.role === 'merchant' && !merchantId;
    const sales = user?.role === 'merchant_sales' && !merchantId;
    const accounts = user?.role === 'merchant_accounts' && !merchantId;
    const allowed = admin || owner || sales || accounts;
    const [report, setReport] = useState<Report>();
    const [email, setEmail] = useState('');
    const [role, setRole] = useState('merchant_sales');
    const [filter, setFilter] = useState('');
    const [page, setPage] = useState(1);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');
    const [createOrder, setCreateOrder] = useState(false);
    const [paymentIntent, setPaymentIntent] = useState<Parameters<typeof PaymentRequestModal>[0]['paymentIntent']>(null);
    const path = admin ? `/merchant-team/admin/${merchantId}/report` : '/merchant-team/report';

    const refresh = useCallback(async (signal?: AbortSignal) => {
        const { data } = await api.get<Report>(path, { signal, params: { page, actor: filter } });
        if (!signal?.aborted) setReport(data);
    }, [path, page, filter]);

    useEffect(() => {
        if (!allowed) return;
        const controller = new AbortController();
        setMessage('');
        void refresh(controller.signal).catch(() => {
            if (!controller.signal.aborted) setMessage('Could not load staff activity.');
        });
        return () => controller.abort();
    }, [allowed, refresh]);

    async function perform(action: () => Promise<unknown>, success: string) {
        if (busy) return;
        setBusy(true);
        setMessage('');
        try {
            await action();
            setMessage(success);
            await refresh();
        } catch (error) {
            setMessage((error as { response?: { data?: { message?: string } } }).response?.data?.message
                || 'Unable to complete this request.');
        } finally {
            setBusy(false);
        }
    }

    function invite(event: FormEvent) {
        event.preventDefault();
        void perform(async () => {
            await api.post('/merchant-team/invites', { email, role });
            setEmail('');
        }, 'Invitation sent.');
    }

    function collect(orderId: number) {
        void perform(async () => {
            const { data } = await api.post(`/purchase-orders/${orderId}/payment-request`);
            setPaymentIntent(data.data?.paymentIntent);
        }, 'Payment request opened.');
    }

    if (!allowed) return <Navigate to="/dashboard" replace />;
    const orders = report?.orders ?? [];
    return <main className="container text-light py-4 merchant-team">
        {owner && <Link className="btn btn-outline-light mb-3" to="/dashboard">Dashboard</Link>}
        {admin && <Link className="btn btn-outline-light mb-3" to={`/admin/merchants/${merchantId}`}>Merchant details</Link>}
        {(sales || accounts) && <button type="button" className="btn btn-outline-light mb-3" onClick={logout}>Sign out</button>}
        <h1>{accounts ? 'Sales reconciliation' : sales ? 'Sales orders' : 'Merchant team'}</h1>
        {(admin || owner) && report && <p className="merchant-team__muted">Staff accounts {report.enabled ? 'enabled' : 'disabled'}</p>}
        {message && <p role="status">{message}</p>}
        {admin && report && <button type="button" className="btn btn-primary mb-3" disabled={busy}
            onClick={() => void perform(() => api.put(`/admin/merchant-staff/${merchantId}/access`,
                { enabled: !report.enabled }), 'Staff access updated.')}>
            {report.enabled ? 'Disable staff accounts' : 'Enable staff accounts'}
        </button>}
        {owner && report?.enabled === false && <p>Staff accounts require administrator activation.</p>}
        {owner && report?.enabled && (
            <form onSubmit={invite} className="mb-4">
                <h2>Invite staff</h2>
                <label className="form-label" htmlFor="staff-email">Email</label>
                <input id="staff-email" className="form-control mb-2" type="email" maxLength={100}
                    value={email} onChange={event => setEmail(event.target.value)} required />
                <label className="form-label" htmlFor="staff-role">Role</label>
                <select id="staff-role" className="form-select mb-2" value={role} onChange={event => setRole(event.target.value)}>
                    <option value="merchant_sales">Sales</option><option value="merchant_accounts">Accounts (read-only)</option>
                </select>
                <button className="btn btn-primary" disabled={busy}>Send invitation</button>
            </form>
        )}
        {report?.members && <section className="mb-4">
            <h2>Staff members</h2>
            {report.members.length === 0 && <p>No staff members have accepted an invitation.</p>}
            <ul className="list-group">
                {report.members.map(member => <li key={member.id} className="list-group-item d-flex flex-wrap gap-2 justify-content-between">
                    <span className="text-break">{member.email} / {roleLabel(member.role)} / {member.active ? 'Active' : 'Disabled'}</span>
                    {owner && report.enabled && <button type="button" className="btn btn-sm btn-outline-secondary" disabled={busy}
                        onClick={() => void perform(() => api.patch(`/merchant-team/members/${member.id}`,
                            { active: !member.active }), 'Staff member updated.')}>
                        {member.active ? 'Disable' : 'Enable'}
                    </button>}
                </li>)}
            </ul>
        </section>}
        {sales && report && <button type="button" className="btn btn-primary mb-3" onClick={() => setCreateOrder(true)}>New order</button>}
        {report && <section className="mb-4">
            <h2>Recent orders</h2>
            {!!report.members?.length && <>
                <label className="form-label" htmlFor="staff-filter">Filter by staff member</label>
                <select id="staff-filter" className="form-select mb-2" value={filter} onChange={event => { setFilter(event.target.value); setPage(1); }}>
                    <option value="">All staff</option>
                    {report.members.map(member => <option key={member.id} value={member.email}>{member.email}</option>)}
                </select>
            </>}
            <p>{orders.length ? `Page ${report.page} / ${orders.length} ${orders.length === 1 ? 'order' : 'orders'}` : 'No orders to show.'}</p>
            {!!orders.length && <>
            <div className="table-responsive"><table className="table table-dark">
                <thead><tr><th>Order</th><th>Total</th><th>Status</th><th>Created by</th><th>Collection started by</th>
                    <th>Paid at</th><th>Payment reference</th>{sales && <th>Payment</th>}</tr></thead>
                <tbody>{orders.map(order => <tr key={order.id}>
                    <th scope="row">{order.reference}</th><td>{money.format(Number(order.total))}</td>
                    <td>{order.paymentStatus === 'paid' ? 'Paid' : order.status}</td>
                    <td>{order.creator || 'Unrecorded'}<br />{time(order.createdAt)}</td>
                    <td>{order.collector || 'Unrecorded'}<br />{time(order.collectionStartedAt)}</td>
                    <td>{time(order.paidAt)}</td><td>{order.paymentReference || '—'}</td>
                    {sales && <td>{['pending', 'approved'].includes(order.status) && order.paymentStatus !== 'paid' &&
                        <button type="button" className="btn btn-sm btn-outline-light" disabled={busy} onClick={() => collect(order.id)}>Open payment request</button>}</td>}
                </tr>)}</tbody>
            </table></div>
            </>}
            {(page > 1 || report.hasMore) && <div className="d-flex gap-2">
                <button type="button" className="btn btn-outline-light" disabled={page <= 1}
                    onClick={() => setPage(value => value - 1)}>Previous</button>
                <button type="button" className="btn btn-outline-light" disabled={!report.hasMore}
                    onClick={() => setPage(value => value + 1)}>Next</button>
            </div>}
        </section>}
        {report?.sessions && <section>
            <h2>Staff sign-in history</h2>
            {!report.sessions.length ? <p>No staff sign-ins recorded.</p> :
            <div className="table-responsive"><table className="table table-dark">
                <thead><tr><th>Account</th><th>Signed in</th><th>Last session refresh</th><th>Session ended</th><th>Reason</th></tr></thead>
                <tbody>{report.sessions.map((session, index) => {
                    const expired = Date.parse(session.expiresAt) <= Date.now();
                    const ended = session.endedAt || (expired ? session.expiresAt : null);
                    return <tr key={index}><th scope="row">{session.email}</th><td>{time(session.signedInAt)}</td>
                        <td>{time(session.lastSeenAt)}</td><td>{time(ended)}</td>
                        <td>{session.reason?.replaceAll('_', ' ') || (expired ? 'Expired' : 'Active')}</td></tr>;
                })}</tbody>
            </table></div>}
        </section>}
        {report?.events && <section className="mt-4">
            <h2>Team activity</h2>
            {!report.events.length && <p>No team activity recorded.</p>}
            <ul className="list-group">
                {report.events.map(event => <li key={event.id} className="list-group-item text-break">
                    <strong>{activityLabels[event.action] || event.action}</strong>
                    {(event.active || event.enabled) && <span className="badge text-bg-secondary ms-2">{(event.active || event.enabled) === 'true' ? 'Enabled' : 'Disabled'}</span>}
                    <div>{event.email || 'Unknown account'}</div>
                    <time className="merchant-team__muted" dateTime={event.occurredAt}>{time(event.occurredAt)}</time>
                    {event.orderId && <div>Order #{event.orderId}</div>}
                    {event.staffEmail && <div>{event.staffEmail}</div>}
                </li>)}
            </ul>
        </section>}
        {sales && <>
            <CreatePurchaseOrderModal open={createOrder} onClose={() => setCreateOrder(false)} onCreateSuccess={result => {
                setCreateOrder(false);
                if (result.paymentIntent) setPaymentIntent(result.paymentIntent);
                void refresh().catch(() => setMessage('Order saved. Could not refresh the order list.'));
            }} />
            <PaymentRequestModal open={!!paymentIntent} paymentIntent={paymentIntent} onClose={() => setPaymentIntent(null)} />
        </>}
    </main>;
}
