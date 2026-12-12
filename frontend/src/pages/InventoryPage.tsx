import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import api from '../services/api';
import { parseCatalogCsv, type CatalogItem } from '../services/inventoryCatalog';

type Catalog = { enabled: boolean; items: CatalogItem[] };

export default function InventoryPage() {
    const { user } = useAuth();
    const [catalog, setCatalog] = useState<Catalog | null>(null);
    const [search, setSearch] = useState('');
    const [query, setQuery] = useState('');
    const [revision, setRevision] = useState(0);
    const [busy, setBusy] = useState(false);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(false);
    const [message, setMessage] = useState('');

    useEffect(() => {
        if (user?.role !== 'merchant') return;
        const request = new AbortController();
        setLoading(true);
        setLoadError(false);
        void api.get<Catalog>('/inventory', { params: { q: query }, signal: request.signal })
            .then(({ data }) => { if (!request.signal.aborted) setCatalog(data); })
            .catch(() => { if (!request.signal.aborted) setLoadError(true); })
            .finally(() => { if (!request.signal.aborted) setLoading(false); });
        return () => request.abort();
    }, [user?.role, query, revision]);

    if (user?.role !== 'merchant') return <Navigate to="/dashboard" replace />;

    async function toggleInventory(enabled: boolean) {
        setBusy(true);
        setMessage('');
        try {
            const { data } = await api.put<{ enabled: boolean }>('/inventory/settings', { enabled });
            setCatalog({ enabled: data.enabled, items: [] });
            setRevision(value => value + 1);
            setMessage(data.enabled ? 'Inventory enabled.' : 'Inventory disabled.');
        } catch {
            setMessage('Could not update inventory. Please try again.');
        } finally {
            setBusy(false);
        }
    }

    async function importInventory(file: File) {
        setBusy(true);
        setMessage('');
        try {
            const items = parseCatalogCsv(await file.text());
            const { data } = await api.post<{ imported: number }>('/inventory/import', { items });
            setMessage(`Imported ${data.imported} catalog products.`);
            setSearch('');
            setQuery('');
            setRevision(value => value + 1);
        } catch (error) {
            const responseMessage = (error as { response?: { data?: { message?: string } } })?.response?.data?.message;
            setMessage(responseMessage || (error instanceof Error ? error.message : 'Could not import the catalog.'));
        } finally {
            setBusy(false);
        }
    }

    function searchCatalog(event: FormEvent) {
        event.preventDefault();
        setQuery(search.trim());
    }

    return (
        <main className="container py-4 text-light">
            <Link className="btn btn-outline-light mb-3" to="/dashboard">Back to dashboard</Link>
            <h1>Inventory</h1>
            <p>Import products, review stock, and add catalog items when creating orders.</p>
            {catalog && (
                <label className="form-check form-switch mb-3">
                    <input className="form-check-input" type="checkbox" checked={catalog.enabled}
                        disabled={busy || loading || loadError}
                        onChange={event => void toggleInventory(event.target.checked)} />
                    Enable inventory catalog
                </label>
            )}
            <p role="status">{message}</p>
            {loading && <p role="status">Loading inventory…</p>}
            {loadError && <p role="alert">Inventory could not be loaded.{' '}
                <button type="button" className="btn btn-outline-light btn-sm"
                    onClick={() => setRevision(value => value + 1)}>Retry</button>
            </p>}
            {catalog?.enabled && !loadError && (
                <>
                    <p>Importing an existing SKU replaces its available stock with the quantity in the CSV.</p>
                    <label className="form-label" htmlFor="inventory-csv">Import catalog CSV</label>
                    <input className="form-control mb-2" id="inventory-csv" type="file" accept=".csv,text/csv"
                        disabled={busy || loading} onChange={event => {
                            const file = event.target.files?.[0];
                            event.target.value = '';
                            if (file) void importInventory(file);
                        }} />
                    <p className="text-break">CSV header <code>externalId,name,unitPrice,stockQuantity</code></p>
                    <form className="d-flex flex-wrap gap-2 mb-3" onSubmit={searchCatalog}>
                        <input className="form-control" aria-label="Search catalog by name or SKU" type="search"
                            placeholder="Search by name or SKU" value={search} maxLength={100}
                            onChange={event => { setSearch(event.target.value); if (!event.target.value) setQuery(''); }} />
                        <button className="btn btn-primary" type="submit">Search</button>
                    </form>
                    {!loading && !catalog.items.length && <p>{query ? 'No products match your search.' : 'Import a CSV to add products.'}</p>}
                    {!loading && catalog.items.length > 0 && (
                        <div className="table-responsive">
                            <table className="table table-dark">
                                <caption className="text-light">Catalog products, up to 100 results</caption>
                                <thead><tr><th>Product</th><th>SKU</th><th>Unit price</th><th>Available</th><th>Sold</th></tr></thead>
                                <tbody>{catalog.items.map(item => (
                                    <tr key={item.id}>
                                        <th scope="row">{item.name}</th><td>{item.externalId}</td>
                                        <td>{Number(item.unitPrice).toLocaleString('en-NG', { style: 'currency', currency: 'NGN' })}</td>
                                        <td>{item.stockQuantity ?? 'Untracked'}</td><td>{item.soldQuantity ?? '—'}</td>
                                    </tr>
                                ))}</tbody>
                            </table>
                        </div>
                    )}
                </>
            )}
        </main>
    );
}
