import AppLoader from '../components/AppLoader';
import type { Catalogue } from './Inventory';
import { FormEvent, useEffect, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import api from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import {
  FiFileText,
  FiCheckCircle,
  FiClock,
  FiRefreshCw,
  FiLogOut,
  FiPlus,
  FiSearch,
} from 'react-icons/fi';
import './Sales.css';
import payVerifyLogo from '../assets/payverify-logo.png';
type Member = {
  id: number;
  email: string;
  merchant_id: number;
  active: boolean;
  suspended: boolean;
};
type Team = { businesses: { id: number; name: string }[]; members: Member[] };
type Sale = {
  id: number;
  intent: string;
  customer_name: string;
  customer_email: string;
  amount: string;
  status: string;
  link: string | null;
  issued_at: string;
};
const errorText = (err: any) =>
  err.response?.data?.message || 'Request failed. Refresh before trying again.';
const values = (form: HTMLFormElement) => Object.fromEntries(new FormData(form));
const email = (
  <label className="form-label">
    Email address
    <input className="form-control" required name="email" type="email" maxLength={100} />
  </label>
);

export function AcceptSales() {
  const [params] = useSearchParams();
  const [message, setMessage] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post('/sales/accept', { ...values(e.currentTarget), invite: params.get('invite') });
      setDone(true);
    } catch (err) {
      setMessage(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="container py-5" style={{ maxWidth: 480 }}>
      <h1 className="h3">Join PayVerify Sales</h1>
      {done ? (
        <p>
          Your account is ready. <Link to="/login">Sign in to PayVerify</Link>
        </p>
      ) : (
        <form className="card p-4 gap-3" onSubmit={submit}>
          {email}
          <label>
            Invitation code
            <input
              className="form-control"
              name="otp"
              inputMode="numeric"
              pattern="[0-9]{6}"
              autoComplete="one-time-code"
              required
            />
          </label>
          <label>
            Create a password
            <input
              className="form-control"
              type="password"
              name="password"
              autoComplete="new-password"
              minLength={15}
              required
            />
            <small>Use at least 15 characters and at most 72 UTF-8 bytes.</small>
          </label>
          <button className="btn btn-primary" disabled={busy}>
            Accept invitation
          </button>
          <div role="alert">{message}</div>
        </form>
      )}
    </main>
  );
}
export function SalesTeam() {
  const { user } = useAuth();
  const [params] = useSearchParams();
  const [choice, setBusiness] = useState(params.get('business') || '');
  const [data, setData] = useState<Team>({ businesses: [], members: [] });
  const business =
    data.businesses.length === 1
      ? String(data.businesses[0].id)
      : data.businesses.some((b) => String(b.id) === choice)
        ? choice
        : '';
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const load = async () => setData((await api.get<Team>('/sales/team')).data);
  useEffect(() => {
    if (user?.role === 'merchant') void load().catch((e) => setMessage(errorText(e)));
  }, [user?.id, user?.role]);
  if (user?.role !== 'merchant') return <Navigate to="/dashboard" replace />;
  async function update(body: object, id?: number) {
    setBusy(true);
    setMessage('');
    try {
      if (id) await api.patch('/sales/team/' + id, body);
      else await api.post('/sales/team', body);
      await load();
      setMessage(id ? 'Access updated.' : 'Invitation sent. The code expires in 10 minutes.');
    } catch (err) {
      setMessage(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="container py-4">
      <Link to="/dashboard">Back to dashboard</Link>
      <h1 className="h3 mt-4">Sales team</h1>
      <p>Sales users can create invoices and see only their own sales.</p>
      <form
        className="d-flex flex-wrap align-items-center gap-3 mb-3"
        onSubmit={(e) => {
          e.preventDefault();
          void update(values(e.currentTarget));
        }}
      >
        <label className="form-label">
          Business
          <select
            name="merchantId"
            className="form-select"
            required
            value={business}
            onChange={(e) => setBusiness(e.target.value)}
          >
            <option value="">Choose a business</option>
            {data.businesses.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
        {email}
        <button disabled={busy || !business} className="btn btn-primary">
          Invite to Sales
        </button>
      </form>
      {business && (
        <p>
          <Link to={'/inventory?business=' + encodeURIComponent(business)}>
            View this business’s inventory
          </Link>{' '}
          · Invitations link the salesperson to this business’s catalogue.
        </p>
      )}
      <p role="status">{message}</p>
      {data.members
        .filter((m) => !business || String(m.merchant_id) === business)
        .map((m) => (
          <div key={m.id} className="d-flex flex-wrap gap-3 align-items-center border-top py-3">
            <strong>{m.email}</strong>
            <span>{data.businesses.find((b) => b.id === m.merchant_id)?.name}</span>
            <span>{m.suspended ? 'Suspended' : m.active ? 'Active' : 'Invited'}</span>
            {!m.active && !m.suspended && (
              <button
                className="btn btn-outline-primary"
                disabled={busy}
                onClick={() => update({ merchantId: m.merchant_id, email: m.email })}
              >
                Resend invite
              </button>
            )}
            <button
              className="btn btn-outline-secondary"
              disabled={busy}
              onClick={() => update({ suspended: !m.suspended }, m.id)}
            >
              {m.suspended ? 'Restore' : 'Suspend'}
            </button>
          </div>
        ))}
    </main>
  );
}

const money = (n: number) =>
  '₦' + n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function SalesDashboard() {
  const { user, logout } = useAuth();
  if (user?.role !== 'sales') return <Navigate to="/dashboard" replace />;
  return <SalesWorkspace key={user.id} account={user.email} logout={logout} />;
}
function SalesWorkspace({ account, logout }: { account: string; logout: () => void }) {
  const [invoices, setSales] = useState<Sale[] | null>(null);
  const [catalogue, setCatalogue] = useState<Catalogue>();
  const [productId, select] = useState(0);
  const [quantity, setQuantity] = useState(1);
  const product = catalogue?.items.find((p) => p.id === productId);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  async function load() {
    setLoading(true);
    setFailed(false);
    try {
      const products = (await api.get<Catalogue>('/sales/catalogue')).data;
      setCatalogue(products);
      setSales((await api.get<Sale[]>('/sales/invoices')).data);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void load();
  }, []);
  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setMessage('');
    try {
      await action();
    } catch (err) {
      setMessage(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    void perform(async () => {
      const data = values(form);
      try {
        await api.post(
          '/sales/invoices',
          catalogue?.enabled
            ? { ...data, productId, quantity, expectedPrice: product?.unit_price }
            : data,
        );
      } catch (e: any) {
        if (e.response?.status === 409) await load();
        throw e;
      }
      form.reset();
      select(0);
      setQuantity(1);
      setQuery('');
      setMessage('Invoice created. Share its payment link with your customer.');
      await load();
    });
  }
  if (invoices === null && loading) return <AppLoader label="Loading sales…" />;
  const sales = invoices ?? [];
  const filtered = sales.filter((s) =>
    [s.customer_name, s.customer_email, '#' + s.id, s.status]
      .join(' ')
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const total = (status: string) =>
    money(sales.filter((s) => s.status === status).reduce((sum, s) => sum + Number(s.amount), 0));
  const tiles = [
    { name: 'Invoices', value: sales.length, Icon: FiFileText, color: '#91c4ff' },
    { name: 'Paid', value: total('paid'), Icon: FiCheckCircle, color: '#62e6bd' },
    { name: 'Pending', value: total('pending'), Icon: FiClock, color: '#ffce78' },
  ];
  return (
    <main className="pv-dash-bg sales-view">
      <div className="container py-4">
        <header className="sales-line">
          <div className="sales-brand">
            <span className="sales-logo">
              <img src={payVerifyLogo} alt="PayVerify" />
            </span>
            <span className="sales-role">Sales</span>
          </div>
          <div className="sales-line">
            <span>{account}</span>
            <button onClick={logout} className="btn btn-outline-light btn-sm">
              <FiLogOut /> Sign out
            </button>
          </div>
        </header>
        <div className="sales-line my-4">
          <div>
            <h1>Sales dashboard</h1>
            <small>{catalogue?.business} · Based on your latest 100 invoices</small>
          </div>
          <button
            className="btn btn-outline-light btn-sm"
            disabled={busy || loading}
            onClick={() => void load()}
          >
            <FiRefreshCw /> {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
        {failed && (
          <div role="alert" className="alert alert-warning">
            Couldn’t load your invoices. Refresh to try again.
          </div>
        )}
        <div className="sales-tiles">
          {tiles.map(({ name, value, Icon, color }) => (
            <div key={name} className="pv-glass-card sales-tile">
              <Icon size={24} style={{ color }} aria-hidden="true" />
              <div>
                <small>{name}</small>
                <div className="pv-tile-value">{loading || failed ? '—' : value}</div>
              </div>
            </div>
          ))}
        </div>
        <section className="pv-glass-card sales-invoice-panel p-4 my-4">
          <h2>Create an invoice</h2>
          <form className="sales-fields" onSubmit={submit}>
            <label>
              Customer name
              <input className="form-control" name="name" maxLength={150} required />
            </label>
            {email}
            {catalogue?.enabled ? (
              <>
                <label>
                  Product or service
                  <select
                    required
                    className="form-control"
                    value={productId || ''}
                    onChange={(e) => {
                      select(Number(e.target.value));
                      setQuantity(1);
                    }}
                  >
                    <option value="">Select an item</option>
                    {catalogue.items.map((p) => (
                      <option key={p.id} value={p.id} disabled={p.available === 0}>
                        {[p.name, p.sku, p.barcode].filter(Boolean).join(' · ')} ·{' '}
                        {money(Number(p.unit_price))} ·{' '}
                        {p.tracked
                          ? p.available
                            ? p.available + ' available'
                            : 'Out of stock'
                          : 'Service'}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Quantity
                  <input
                    type="number"
                    className="form-control"
                    min={1}
                    max={product?.available ?? 2147483647}
                    required
                    value={quantity || ''}
                    onChange={(e) => setQuantity(Number(e.target.value))}
                  />
                </label>
              </>
            ) : (
              <>
                <label>
                  Product or service
                  <input className="form-control" name="item" maxLength={150} required />
                </label>
                <label>
                  Amount (₦)
                  <input
                    className="form-control"
                    name="amount"
                    type="number"
                    min="0.01"
                    max="9999999999.99"
                    step="0.01"
                    placeholder="0.00"
                    required
                  />
                </label>
              </>
            )}
            <button
              className="btn btn-primary"
              disabled={
                busy ||
                loading ||
                failed ||
                !catalogue ||
                (catalogue.enabled &&
                  (!product || quantity < 1 || quantity > (product.available ?? 2147483647)))
              }
            >
              <FiPlus /> Create invoice
            </button>
          </form>
          {catalogue?.enabled && (
            <div className="sales-line mt-3" role="status">
              {product?.thumbnail && (
                <img src={product.thumbnail} className="rounded" alt="" width="56" height="56" />
              )}
              <span>
                {product
                  ? product.name +
                    ' · ' +
                    money(Number(product.unit_price)) +
                    ' each · ' +
                    (product.tracked ? product.available + ' available' : 'Service')
                  : catalogue.items.length
                    ? 'Choose an item to see its price and availability.'
                    : 'No active items. Contact your merchant.'}
              </span>
              {product && <strong>Total {money(Number(product.unit_price) * quantity)}</strong>}
            </div>
          )}
        </section>
        <div role="status">{message && <div className="alert alert-info">{message}</div>}</div>
        <section className="pv-glass-card p-4">
          <div className="sales-line mb-3">
            <h2>My invoices</h2>
            <label className="sales-search">
              <FiSearch />
              <input
                type="search"
                className="form-control"
                aria-label="Search invoices"
                placeholder="Customer, invoice or status"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
          </div>
          {!failed && !loading && !filtered.length ? (
            <div className="text-center py-4">
              <FiFileText size={30} className="mb-2" />
              <strong className="d-block">
                {sales.length ? 'No matching invoices' : 'No invoices yet'}
              </strong>
              <small>
                {sales.length
                  ? 'Try another search.'
                  : 'Create your first invoice above to get a payment link.'}
              </small>
            </div>
          ) : (
            <div className="table-responsive">
              <table className="table align-middle mb-0">
                <thead>
                  <tr>
                    {['Invoice', 'Date', 'Customer', 'Amount', 'Status', 'Payment'].map((title) => (
                      <th key={title}>{title}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {!failed &&
                    filtered.map((s) => (
                      <tr key={s.id}>
                        <td data-label="Invoice">#{s.id}</td>
                        <td data-label="Date">{new Date(s.issued_at).toLocaleDateString()}</td>
                        <td data-label="Customer">
                          {s.customer_name}
                          <br />
                          <small>{s.customer_email}</small>
                        </td>
                        <td data-label="Amount">{money(Number(s.amount))}</td>
                        <td data-label="Status">
                          <span className="sales-status" data-state={s.status}>
                            {s.status}
                          </span>
                        </td>
                        <td>
                          {s.link && (
                            <div className="d-flex gap-2">
                              <button
                                className="btn btn-sm btn-primary"
                                disabled={busy || loading}
                                onClick={() =>
                                  perform(async () => {
                                    await api.post('/sales/send-link', {
                                      paymentIntentId: s.intent,
                                    });
                                    setMessage('Invoice accepted for email delivery.');
                                  })
                                }
                              >
                                Email invoice
                              </button>
                              <button
                                className="btn btn-sm btn-outline-light"
                                onClick={() =>
                                  navigator.clipboard.writeText(s.link!).then(
                                    () => setMessage('Link copied.'),
                                    () => setMessage('Unable to copy link.'),
                                  )
                                }
                              >
                                Copy link
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
