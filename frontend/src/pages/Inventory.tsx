import { useState, useEffect, FormEvent } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { FiBox, FiAlertCircle, FiUsers, FiShoppingBag } from 'react-icons/fi';
import './Inventory.css';
import { useAuth } from '../contexts/AuthContext';
import api from '../services/api';
import './Sales.css';

export type Product = {
  id: number;
  name: string;
  unit_price: string;
  tracked: boolean;
  available: number | null;
  sku: string | null;
  barcode: string | null;
  category: string | null;
  thumbnail: string | null;
};
export type Catalogue = { business: string; enabled: boolean; items: Product[] };
type Row = Product & {
  stock_quantity: number;
  reserved_quantity: number;
  active: boolean;
  revision: number;
  unit_cost: string | null;
  low_threshold: number;
};
type Stock = {
  business: string;
  enabled: boolean;
  items: Row[];
  team: { email: string; active: boolean; suspended: boolean }[];
  activity: {
    email: string;
    order_id: number;
    item_name: string;
    state: 'held' | 'sold' | 'released';
    quantity: number;
    changed_at: string;
  }[];
  valuation: { value: string; unpriced: number };
};
const currency = (v: string) =>
  '₦' + Number(v).toLocaleString('en-NG', { minimumFractionDigits: 2 });
const low = (i: Row) => i.active && i.tracked && (i.available ?? 0) <= i.low_threshold;
async function thumbnail(file: File) {
  if (file.size > 5 * 1024 * 1024) throw Error();
  const img = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 128;
    const ctx = canvas.getContext('2d')!;
    const side = Math.min(img.width, img.height);
    ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 128, 128);
    return canvas.toDataURL('image/jpeg', 0.7);
  } finally {
    img.close();
  }
}
export default function Inventory() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const [shops, setShops] = useState<{ id: number; name: string }[]>([]);
  const shop = Number(params.get('business') || shops[0]?.id || 0);
  const [error, setError] = useState('');
  useEffect(() => {
    if (user?.role !== 'merchant') return;
    api
      .get('/sales/team')
      .then(({ data }) => {
        setShops(data.businesses);
        if (!data.businesses.length) setError('No approved business available.');
      })
      .catch(() => setError('Could not load businesses.'));
  }, [user?.id, user?.role]);
  if (user?.role !== 'merchant') return <Navigate to="/dashboard" replace />;
  return (
    <main className="pv-dash-bg sales-view">
      <div className="container py-4">
        <Link className="text-info" to="/dashboard">
          ← Dashboard
        </Link>
        <div className="sales-line my-4">
          <h1>Inventory</h1>
          <label>
            Business
            <select
              className="form-control"
              value={shop}
              onChange={(e) => setParams({ business: e.target.value })}
            >
              <option value="" disabled>
                Choose a business
              </option>
              {shops.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        {error && <p role="alert">{error}</p>}
        {shops.some((s) => s.id === shop) ? (
          <StockPanel key={shop} shop={shop} />
        ) : (
          shops.length > 0 && <p>Choose an available business.</p>
        )}
      </div>
    </main>
  );
}
function StockPanel({ shop }: { shop: number }) {
  const [stock, setStock] = useState<Stock>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [service, setService] = useState(false);
  const [search, setSearch] = useState('');
  const [alerts, setAlerts] = useState(false);
  const visible =
    stock?.items.filter(
      (i) =>
        (!alerts || low(i)) &&
        [i.name, i.category, i.sku, i.barcode]
          .join(' ')
          .toLowerCase()
          .includes(search.trim().toLowerCase()),
    ) ?? [];
  async function update(body?: object) {
    setBusy(true);
    setMessage('');
    try {
      const url = '/sales/inventory/' + shop;
      const result = body ? await api.post<Stock>(url, body) : await api.get<Stock>(url);
      setStock(result.data);
      if (body) setMessage('Inventory saved.');
      return true;
    } catch (e: any) {
      setMessage(e.response?.data?.message || 'Unable to load inventory. Try refreshing.');
      return false;
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void update();
  }, [shop]);
  async function save(e: FormEvent<HTMLFormElement>, item?: Row) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const tracked = item?.tracked ?? !service;
    const file = data.get('photo') as File;
    let picture: string | null | undefined = data.has('remove') ? null : undefined;
    if (file?.size) {
      setBusy(true);
      try {
        picture = await thumbnail(file);
      } catch {
        setMessage('Use a valid JPG, PNG or WebP up to 5 MB.');
        setBusy(false);
        return;
      }
    }
    const ok = await update({
      sku: data.get('sku'),
      barcode: data.get('barcode'),
      category: data.get('category'),
      cost: data.get('cost'),
      threshold: Number(data.get('threshold')),
      thumbnail: picture,
      id: item?.id,
      revision: item?.revision,
      name: data.get('name'),
      price: data.get('price'),
      tracked,
      stock: tracked ? Number(data.get('stock')) : 0,
      active: !item || data.has('active'),
    });
    if (ok && !item) {
      form.reset();
      setService(false);
    }
  }
  function fields(item?: Row) {
    return (
      <>
        <label>
          Name
          <input
            className="form-control"
            name="name"
            required
            maxLength={150}
            defaultValue={item?.name}
          />
        </label>
        <label>
          Unit price (₦)
          <input
            className="form-control"
            type="number"
            min="0.01"
            step="0.01"
            max="9999999999.99"
            required
            name="price"
            defaultValue={item?.unit_price}
          />
        </label>
        {(item?.tracked ?? !service) && (
          <label>
            On hand
            <input
              className="form-control"
              type="number"
              min={item?.reserved_quantity ?? 0}
              max={2147483647}
              required
              name="stock"
              defaultValue={item?.stock_quantity}
            />
          </label>
        )}
        <label>
          Category
          <input
            className="form-control"
            name="category"
            maxLength={80}
            defaultValue={item?.category ?? ''}
          />
        </label>
        <label>
          SKU
          <input
            className="form-control"
            name="sku"
            maxLength={64}
            defaultValue={item?.sku ?? ''}
          />
        </label>
        <label>
          Barcode
          <input
            className="form-control"
            name="barcode"
            maxLength={64}
            defaultValue={item?.barcode ?? ''}
          />
        </label>
        {(item?.tracked ?? !service) && (
          <>
            <label>
              Unit cost (₦) · private
              <input
                className="form-control"
                name="cost"
                type="number"
                min={0}
                step="0.01"
                defaultValue={item?.unit_cost ?? ''}
              />
            </label>
            <label>
              Low stock at
              <input
                required
                className="form-control"
                name="threshold"
                type="number"
                min={0}
                defaultValue={item?.low_threshold ?? 3}
              />
            </label>
          </>
        )}
        <label>
          Photo · up to 5 MB
          <input
            className="form-control"
            type="file"
            name="photo"
            accept="image/png,image/jpeg,image/webp"
          />
        </label>
        {item?.thumbnail && (
          <label>
            <input type="checkbox" name="remove" /> Remove photo
          </label>
        )}
        {item ? (
          <label>
            <input type="checkbox" name="active" defaultChecked={item.active} /> Active
          </label>
        ) : (
          <label>
            <input
              type="checkbox"
              checked={service}
              onChange={(e) => setService(e.target.checked)}
            />{' '}
            Service (no stock)
          </label>
        )}
        <button className="btn btn-primary" disabled={busy}>
          {item ? 'Save changes' : 'Add item'}
        </button>
      </>
    );
  }
  return (
    <div className="inventory-panel">
      {stock && (
        <>
          <div className="inventory-metrics mb-4">
            {[
              {
                title: 'On hand',
                value: stock.items.reduce((sum, i) => sum + i.stock_quantity, 0),
                Icon: FiBox,
              },
              {
                title: 'Reserved',
                value: stock.items.reduce((sum, i) => sum + i.reserved_quantity, 0),
                Icon: FiShoppingBag,
              },
              {
                title: 'Low or out of stock',
                value: stock.items.filter(low).length,
                Icon: FiAlertCircle,
              },
              { title: 'Stock value at cost', value: currency(stock.valuation.value), Icon: FiBox },
            ].map(({ title, value, Icon }) => (
              <div className="pv-glass-card p-3" key={title}>
                <Icon /> <small>{title}</small>
                <strong>{value}</strong>
              </div>
            ))}
          </div>
          {stock.valuation.unpriced > 0 && (
            <p>
              <small>Stock value excludes {stock.valuation.unpriced} items without a cost.</small>
            </p>
          )}
          <section className="pv-glass-card p-3 mb-3">
            <div className="sales-line">
              <h2>
                <FiUsers /> {stock.business} · Sales team
              </h2>
              <Link className="btn btn-primary" to={'/sales-team?business=' + shop}>
                Manage Sales team
              </Link>
            </div>
            {stock.team.map((m) => (
              <div key={m.email} className="sales-line mt-2">
                <span>{m.email}</span>
                <small>{m.suspended ? 'Suspended' : m.active ? 'Active' : 'Invited'}</small>
              </div>
            ))}
            {!stock.team.length && (
              <small>Invite a salesperson to connect them to this business.</small>
            )}
          </section>
        </>
      )}
      <div className="sales-line">
        <button className="btn btn-outline-light" disabled={busy} onClick={() => update()}>
          Refresh
        </button>
        {stock && (
          <label>
            <input
              type="checkbox"
              disabled={busy}
              checked={stock.enabled}
              onChange={(e) => update({ enabled: e.target.checked })}
            />{' '}
            Require catalogue for Sales
          </label>
        )}
      </div>
      <p className="my-3">
        <small>
          When enabled, salespeople can only invoice active catalogue items. Pending invoices
          reserve units until payment, cancellation or expiry. Enter total physical stock, including
          reserved units.
        </small>
      </p>
      <div role="status" className="sticky-top">
        {message && <div className="alert alert-info">{message}</div>}
      </div>
      {stock && (
        <>
          <details className="pv-glass-card sales-invoice-panel p-3 mb-4">
            <summary>+ New product or service</summary>
            <form className="sales-fields" onSubmit={(e) => save(e)}>
              {fields()}
            </form>
          </details>
          <div className="sales-line">
            <h2>Catalogue ({visible.length})</h2>
            <input
              className="form-control inventory-search"
              aria-label="Search inventory"
              type="search"
              placeholder="Name, category, SKU or barcode"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <button
              className="btn btn-outline-light"
              aria-pressed={alerts}
              onClick={() => setAlerts(!alerts)}
            >
              {alerts ? 'Show all' : 'Low stock alerts'}
            </button>
          </div>
          {!visible.length && <p className="mt-3">No matching products or services.</p>}
          {visible.map((item) => (
            <details className="pv-glass-card p-3 mt-3" key={item.id + '-' + item.revision}>
              <summary>
                {item.thumbnail && (
                  <img
                    src={item.thumbnail}
                    width="48"
                    height="48"
                    className="rounded me-2"
                    alt=""
                  />
                )}
                <strong>
                  {[item.name, item.category, item.sku, item.barcode].filter(Boolean).join(' · ')}
                </strong>{' '}
                · {currency(item.unit_price)} ·{' '}
                <span className={low(item) ? 'text-warning' : ''}>
                  {!item.active
                    ? 'Inactive'
                    : item.tracked
                      ? item.available === 0
                        ? 'Out of stock'
                        : item.available + ' available'
                      : 'Service'}
                  {low(item) && item.available ? ' · Low stock' : ''}
                </span>{' '}
                {item.tracked && (
                  <small>
                    {' '}
                    · {item.reserved_quantity} reserved · {item.stock_quantity} on hand
                  </small>
                )}
              </summary>
              <form className="sales-fields" onSubmit={(e) => save(e, item)}>
                {fields(item)}
              </form>
            </details>
          ))}
          <section className="pv-glass-card p-3 my-4">
            <h2>Recent stock activity</h2>
            <small>Latest 25 tracked orders · {stock.business}</small>
            {stock.activity.map((a) => (
              <div className="sales-line border-top border-secondary py-3 mt-2" key={a.order_id}>
                <div>
                  <strong>
                    #{a.order_id} · {a.item_name} × {a.quantity}
                  </strong>
                  <br />
                  <small>
                    {a.email} · {new Date(a.changed_at).toLocaleString()}
                  </small>
                </div>
                <span className="sales-status" data-state={a.state === 'sold' ? 'paid' : 'pending'}>
                  {a.state === 'held' ? 'Reserved' : a.state}
                </span>
              </div>
            ))}
            {!stock.activity.length && (
              <p className="mt-3 mb-0">Tracked Sales invoices will appear here.</p>
            )}
          </section>
        </>
      )}
    </div>
  );
}
