import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation } from 'react-router-dom';
import { toast } from 'react-toastify';
import { useAuth } from '../contexts/AuthContext';
import api from '../services/api';
import './AdminReview.css';

type Notice = { id:string; event_type:string; created_at:string; name:string; application_id:string|null; request_id:string|null; merchant_id?:number|null; is_read:boolean; email_status:string };
type Inbox = { rows:Notice[]; unread:number; hasMore:boolean };
const endpoint = '/settlement-ownership/admin/notifications';
const titles: Record<string,string> = {
    APPLICATION_REVIEW_REQUIRED: 'New merchant application',
    APPLICATION_RETURNED_TO_REVIEW: 'Merchant responded to review',
    APPLICATION_ACTIVATION_COMPLETED: 'Settlement activation complete',
    MERCHANT_SUSPENDED: 'Merchant account suspended',
    MERCHANT_REINSTATED: 'Merchant account reinstated',
    REVIEW_REQUIRED: 'Settlement account review required'
};

export default function AdminNotificationCenter({ full = false }: { full?:boolean }) {
    const { user, isAuthenticated } = useAuth();
    const admin = isAuthenticated && user?.role === 'admin';
    const [inbox,setInbox] = useState<Inbox|null>(null);
    const [open,setOpen] = useState(false);
    const [page,setPage] = useState(1);
    const [unread,setUnread] = useState(false);
    const [error,setError] = useState('');
    const newest = useRef<string|null>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const panel = useRef<HTMLElement>(null);
    const closeButton = useRef<HTMLButtonElement>(null);
    const generation = useRef(0);
    const title = useId();
    const location = useLocation();
    useEffect(() => setOpen(false), [location.key]);
    const dismiss = () => { setOpen(false); trigger.current?.focus(); };

    useLayoutEffect(() => {
        if (!open || !admin || full) return;
        const place = () => {
            if (!trigger.current || !panel.current) return;
            const anchor = trigger.current.getBoundingClientRect();
            const width = panel.current.offsetWidth;
            const viewport = document.documentElement.clientWidth;
            const below = window.innerHeight - Math.max(0,anchor.bottom);
            const above = Math.min(anchor.top,window.innerHeight);
            const flip = below < 350 && above > below;
            panel.current.style.left = Math.max(12, Math.min(viewport - width - 12, anchor.right - width)) + 'px';
            panel.current.style.top = flip ? 'auto' : Math.max(12, anchor.bottom + 8) + 'px';
            panel.current.style.bottom = flip ? Math.max(12, window.innerHeight - above + 8) + 'px' : 'auto';
            panel.current.style.maxHeight = Math.max(0, (flip ? above : below) - 20) + 'px';
        };
        const pointer = (event:PointerEvent) => {
            const target = event.target as Node;
            if (!panel.current?.contains(target) && !trigger.current?.contains(target)) setOpen(false);
        };
        const keyboard = (event:KeyboardEvent) => {
            if (event.key === 'Escape') { event.preventDefault(); dismiss(); }
            if (event.key !== 'Tab' || !panel.current) return;
            const stops = Array.from(panel.current.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), input:not(:disabled)'));
            const first = stops[0];
            const last = stops[stops.length - 1];
            if ((event.shiftKey && document.activeElement === first) || (!event.shiftKey && document.activeElement === last)) {
                event.preventDefault();
                (event.shiftKey ? last : first)?.focus();
            }
        };
        place();
        closeButton.current?.focus({preventScroll:true});
        window.addEventListener('resize', place);
        window.addEventListener('scroll', place, true);
        document.addEventListener('pointerdown', pointer);
        document.addEventListener('keydown', keyboard);
        return () => {
            window.removeEventListener('resize', place);
            window.removeEventListener('scroll', place, true);
            document.removeEventListener('pointerdown', pointer);
            document.removeEventListener('keydown', keyboard);
        };
    }, [open,admin,full]);

    useEffect(() => {
        newest.current = null;
        setInbox(null);
        setOpen(false);
    }, [user?.id]);

    useEffect(() => {
        if (!admin) return;
        let active = true;
        let running = false;
        const poll = async () => {
            if (running) return;
            running = true;
            const version = generation.current;
            try {
                const {data} = await api.get<Inbox>(endpoint, { params: { page, unread } });
                if (!active || version !== generation.current) return;
                setInbox(data); setError('');
                if (!full && page===1 && !unread) {
                    const previous = newest.current;
                    if (previous !== null && document.visibilityState==='visible' &&
                        data.rows.some(item => BigInt(item.id)>BigInt(previous) && item.event_type==='APPLICATION_REVIEW_REQUIRED')) {
                        toast.info('A merchant application is ready for review.');
                    }
                    newest.current = data.rows[0]?.id ?? previous ?? '0';
                }
            } catch { if (active) setError('Notifications could not be loaded.'); }
            finally { running = false; }
        };
        void poll();
        const samePageRead = () => { if (!running) void poll(); };
        window.addEventListener('pv:notification-read',samePageRead);
        const interval = window.setInterval(() => { if (document.visibilityState==='visible') void poll(); }, 20000);
        return () => {
            active=false;
            clearInterval(interval);
            window.removeEventListener('pv:notification-read',samePageRead);
        };
    }, [admin, full, page, unread, user?.id]);

    if (!admin) return null;
    const mark = async (id:string) => {
        try {
            await api.post(endpoint+'/read', {id});
            if (full) window.dispatchEvent(new Event('pv:notification-read'));
            const version = ++generation.current;
            const {data} = await api.get<Inbox>(endpoint, {params:{page,unread}});
            if (version === generation.current) { setInbox(data); setError(''); }
        } catch { setError('Could not update read status.'); }
    };
    const content = <section ref={panel} className={full ? 'pv-admin-inbox pv-admin-inbox-full' : 'pv-admin-inbox pv-admin-inbox-popover'}
            role={full ? undefined : 'dialog'} aria-labelledby={title} id={title+'-panel'}>
            <header><h2 id={title}>Administrator notifications</h2>
                {!full && <button type="button" ref={closeButton} className="pv-inbox-close" aria-label="Close notifications" onClick={dismiss}>×</button>}
            </header>
            <div className="pv-inbox-actions">
                <button type="button" disabled={!inbox?.unread} onClick={() => void mark('all')}>Mark All as Read</button>
                <label><input type="checkbox" checked={unread} onChange={e=>{setUnread(e.target.checked);setPage(1);}} /> Unread only</label>
            </div>
            {error && <p role="alert">{error}</p>}
            {!inbox && !error && <p role="status">Loading notifications…</p>}
            {inbox?.rows.length===0 && <p>No notifications for this view.</p>}
            {inbox?.rows.map(item => <article key={item.id} className={item.is_read ? undefined : 'is-unread'}>
                <strong>{item.name}</strong>
                <p>{titles[item.event_type] ?? item.event_type.replaceAll('_',' ').toLowerCase()}</p>
                <time dateTime={item.created_at}>{new Date(item.created_at).toLocaleString()}</time>
                <small>Email · {item.email_status.replaceAll('_',' ')}</small>
                <div className="pv-inbox-actions"><Link to={item.merchant_id ? '/admin/merchants/'+item.merchant_id : item.application_id ? '/admin/applications/'+item.application_id :
                    '/admin/ownership?request='+encodeURIComponent(item.request_id ?? '')} onClick={()=>{
                    if(!item.is_read) void mark(item.id); setOpen(false);
                }}>{item.merchant_id ? 'View Merchant' : item.application_id ? 'View Application' : 'View Settlement Request'}</Link>
                {!item.is_read && <button type="button" onClick={()=>void mark(item.id)}>Mark as Read</button>}</div>
            </article>)}
            <footer className="pv-inbox-actions">
                {(page>1 || inbox?.hasMore) && <>
                    <button type="button" disabled={page<=1} onClick={()=>setPage(page-1)}>Previous</button>
                    <button type="button" disabled={!inbox?.hasMore} onClick={()=>setPage(page+1)}>Next</button>
                </>}
                {!full && <Link to="/admin/notifications" onClick={()=>setOpen(false)}>View All Notifications</Link>}
            </footer>
        </section>;
    if (full) return <main>{content}</main>;
    return <>
        <button ref={trigger} type="button" className={'pv-notification-trigger'+(inbox?.unread ? ' has-unread' : '')}
            aria-label={inbox ? `Notifications, ${inbox.unread} unread` : 'Notifications'}
            aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? title+'-panel' : undefined}
            onClick={() => setOpen(!open)}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" /></svg>
            {inbox && <span aria-hidden="true">{inbox.unread}</span>}
        </button>
        {open && createPortal(content,document.body)}
    </>;
}
