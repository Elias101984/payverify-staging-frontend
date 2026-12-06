import axios from 'axios';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../config/db';

const subjects: Record<string, string> = {
    MERCHANT_SUSPENDED: 'PayVerify account temporarily suspended',
    MERCHANT_REINSTATED: 'PayVerify account reinstated',
    APPLICATION_SUBMITTED: 'PayVerify application received',
    APPLICATION_REVIEW_REQUIRED: 'PayVerify application ready for review',
    APPLICATION_RETURNED_TO_REVIEW: 'PayVerify application returned to review',
    APPLICATION_UNDER_REVIEW: 'PayVerify application under review',
    APPLICATION_ADDITIONAL_INFORMATION_REQUIRED: 'More information needed for your PayVerify application',
    APPLICATION_REJECTED: 'PayVerify application decision available',
    APPLICATION_SETTLEMENT_APPROVED: 'PayVerify settlement review complete',
    APPLICATION_ACTIVATION_PENDING: 'PayVerify settlement activation pending',
    APPLICATION_RECONCILIATION_REQUIRED: 'PayVerify settlement activation requires review',
    APPLICATION_ACTIVATION_FAILED: 'PayVerify settlement activation needs attention',
    APPLICATION_SIMULATED_ACTIVATED: 'PayVerify local settlement simulation complete',
    APPLICATION_ACTIVATION_COMPLETED: 'PayVerify settlement activation completed',
    APPLICATION_APPROVED: 'PayVerify application approved',
    SUBMISSION_RECEIVED: 'Settlement account verification received',
    REVIEW_REQUIRED: 'Settlement account review required',
    ADDITIONAL_INFORMATION_REQUIRED: 'Additional documentation required',
    RESUBMITTED: 'Additional documentation received',
    APPROVED: 'Settlement account ownership approved',
    REJECTED: 'Settlement account verification unsuccessful',
    ACTIVATED: 'Settlement account activated',
    ACTIVATION_FAILED: 'Settlement account activation requires attention'
};

type Channel = 'email' | 'sms';
type Outcome = { status: 'accepted'; reference: string } |
    { status: 'pending' | 'failed' | 'reconciliation_required'; reference?: never };
type Delivery = {
    outbox_id: string;
    channel: Channel;
    attempts: number;
    event_type: string;
    request_id: string;
    application_id: string | null;
    business_name: string;
    application_status: string | null;
    submitted_at: string | null;
    recipient_type: 'merchant' | 'admin';
    email: string | null;
    phone: string | null;
    merchant_reason: string | null;
};

export type NotificationTransport = (
    recipient: string, subject: string, body: string, key: string, html?: string
) => Promise<Outcome>;

function providerTransports(): Partial<Record<Channel, NotificationTransport>> {
    if (process.env.SETTLEMENT_NOTIFICATIONS_ENABLED !== 'true' ||
        process.env.NODE_ENV !== 'production') return {};

    const transports: Partial<Record<Channel, NotificationTransport>> = {};
    const resendKey = process.env.RESEND_API_KEY;
    const emailFrom = process.env.EMAIL_FROM;
    if (resendKey && emailFrom) {
        transports.email = async (to, subject, body, key, html) => {
            const response = await axios.post('https://api.resend.com/emails', {
                from: emailFrom, to: to.split(','), subject, text: body, ...(html ? { html } : {})
            }, {
                timeout: 10000, maxRedirects: 0, validateStatus: () => true,
                headers: { Authorization: 'Bearer ' + resendKey, 'Idempotency-Key': key }
            });
            if (response.status >= 200 && response.status < 300 && typeof response.data?.id === 'string' && response.data.id) {
                return { status: 'accepted', reference: response.data.id };
            }
            return rejection(response.status);
        };
    }

    const smsToken = process.env.BULKSMSNIGERIA_API_TOKEN;
    const smsFrom = process.env.BULKSMSNIGERIA_SENDER_ID;
    if (smsToken && smsFrom) {
        transports.sms = async (to, _subject, body) => {
            const response = await axios.post('https://www.bulksmsnigeria.com/api/v2/sms', {
                from: smsFrom, to, body, gateway: 'corporate'
            }, {
                timeout: 10000, maxRedirects: 0, validateStatus: () => true,
                headers: { Authorization: 'Bearer ' + smsToken, Accept: 'application/json' }
            });
            const reference = response.data?.data?.message_id;
            if (response.status >= 200 && response.status < 300 &&
                response.data?.status === 'success' && typeof reference === 'string' && reference) {
                return { status: 'accepted', reference };
            }
            return rejection(response.status);
        };
    }

    return transports;
}

function applicationReviewEmail(delivery: Delivery, fixture: boolean): string {
    const url = new URL('/admin/applications/' + encodeURIComponent(delivery.application_id!),
        fixture ? 'http://localhost:5173' : process.env.FRONTEND_URL);
    if ((!fixture && url.protocol !== 'https:') || url.username || url.password) {
        throw new Error('Secure application base URL is required.');
    }
    const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    return `<main style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#101e39">
        <header style="padding:20px;background:#101e39;color:white"><strong>PayVerify</strong></header>
        <h1>New merchant application</h1><p><strong>${escape(delivery.business_name)}</strong></p>
        <p>Submitted ${escape(new Date(delivery.submitted_at!).toISOString())}</p>
        <p>Status: ${escape((delivery.application_status ?? 'UNDER_REVIEW').replace(/_/g,' ').toLowerCase())}</p>
        <p>Submission prerequisites were checked, including email, business details, eligibility, agreements and settlement information.</p>
        <p><a style="display:inline-block;background:#2256a5;color:white;padding:12px;border-radius:8px"
          href="${escape(url.href)}">Review Application</a></p></main>`;
}

function rejection(status: number): Outcome {
    if (status === 429) return { status: 'pending' };
    if ([400, 401, 403, 422].includes(status)) return { status: 'failed' };
    return { status: 'reconciliation_required' };
}

export async function processSettlementNotifications(
    mockTransports?: Partial<Record<Channel, NotificationTransport>>
): Promise<number> {
    if (mockTransports && process.env.NODE_ENV !== 'test') {
        throw new Error('Mock notification transports require the test environment.');
    }
    const transports = mockTransports ?? providerTransports();
    const channels = Object.keys(transports);
    if (!channels.length) return 0;

    await sequelize.query(
        `UPDATE public.settlement_notification_deliveries
         SET status = 'reconciliation_required', updated_at = now()
         WHERE status = 'dispatching' AND updated_at < now() - interval '5 minutes'`
    );

    await sequelize.query(
        `INSERT INTO public.settlement_notification_deliveries (outbox_id, channel)
         SELECT o.id, c.channel
         FROM public.settlement_notification_outbox o
         JOIN public.settlement_notification_context r ON r.id = o.id
         CROSS JOIN (VALUES ('email'), ('sms')) AS c(channel)
         WHERE o.status = 'pending' AND (r.gateway_mode = 'live' OR (:testApplications AND (o.application_id IS NOT NULL OR o.merchant_event_id IS NOT NULL) AND r.gateway_mode='test'))
           AND (o.event_type <> 'ACTIVATED' OR r.request_status = 'ACTIVATED')
           AND ((o.application_id IS NULL AND o.merchant_event_id IS NULL) OR o.recipient_type <> 'admin' OR c.channel='email')
         ON CONFLICT DO NOTHING`,
        { replacements: { testApplications: Boolean(mockTransports) } }
    );

    let processed = 0;
    while (processed < 20) {
        const [delivery] = await sequelize.query<Delivery>(
            `WITH claimed AS (
                 SELECT d.outbox_id, d.channel
                 FROM public.settlement_notification_deliveries d
                 WHERE d.status = 'pending' AND d.channel IN (:channels)
                   AND EXISTS (
                       SELECT 1 FROM public.settlement_notification_outbox o
                       JOIN public.settlement_notification_context r ON r.id = o.id
                       WHERE o.id = d.outbox_id AND (r.gateway_mode = 'live' OR (:testApplications AND (o.application_id IS NOT NULL OR o.merchant_event_id IS NOT NULL) AND r.gateway_mode='test'))
                         AND (o.event_type <> 'ACTIVATED' OR r.request_status = 'ACTIVATED')
                   )
                   AND (d.attempts = 0 OR
                        d.updated_at < now() - interval '1 minute' * power(2, d.attempts))
                 ORDER BY d.outbox_id, d.channel
                 LIMIT 1 FOR UPDATE SKIP LOCKED
             ), dispatched AS (
                 UPDATE public.settlement_notification_deliveries d
                 SET status = 'dispatching', attempts = d.attempts + 1, updated_at = now()
                 FROM claimed c
                 WHERE d.outbox_id = c.outbox_id AND d.channel = c.channel
                 RETURNING d.outbox_id, d.channel, d.attempts
             )
             SELECT d.*, o.event_type, r.reference AS request_id, o.recipient_type,
                    a.id::text AS application_id,m.name AS business_name,a.status AS application_status,a.submitted_at,
                    CASE WHEN u.email_verified_at IS NOT NULL THEN u.email END AS email, m.phone,e.merchant_reason
             FROM dispatched d
             JOIN public.settlement_notification_outbox o ON o.id = d.outbox_id
             JOIN public.settlement_notification_context r ON r.id = o.id
             JOIN public.merchants m ON m.id = r.merchant_id
             LEFT JOIN public.users u ON u.id = m."userId"
             LEFT JOIN public.merchant_onboarding_applications a ON a.id=o.application_id
             LEFT JOIN public.merchant_approval_events e ON e.id=o.merchant_event_id`,
            { type: QueryTypes.SELECT, replacements: { channels, testApplications: Boolean(mockTransports) } }
        );
        if (!delivery) break;

        const { outbox_id, channel, attempts, event_type, request_id } = delivery;
        const subject = event_type === 'APPLICATION_REVIEW_REQUIRED' && delivery.business_name
            ? 'Action Required: New Merchant Application — ' + delivery.business_name.replace(/[\r\n]/g,' ').slice(0,200)
            : subjects[event_type];
        const configuredRecipients = channel === 'email'
            ? process.env.SETTLEMENT_ADMIN_EMAILS
            : process.env.SETTLEMENT_ADMIN_PHONES;
        const merchantRecipient = channel === 'email' ? delivery.email : delivery.phone;
        const recipients = (delivery.recipient_type === 'admin'
            ? configuredRecipients?.split(',') ?? []
            : [merchantRecipient ?? '']).map(value => value.trim()).filter(Boolean);
        const normalized = channel === 'sms'
            ? recipients.map(value => value.replace(/^\+/, '').replace(/^0(?=\d{10}$)/, '234'))
            : recipients;
        const valid = channel === 'sms'
            ? normalized.every(value => /^234\d{10}$/.test(value))
            : normalized.every(value => /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(value));

        let outcome: Outcome = { status: 'failed' };
        if (subject && valid && normalized.length) {
            try {
                const transport = transports[channel]!;
                const explanation = delivery.recipient_type==='merchant' && delivery.merchant_reason ? '. '+delivery.merchant_reason : '.';
                const body = subject + explanation + ' Check your PayVerify dashboard. Reference ' + request_id + '.';
                const html = channel === 'email' && event_type === 'APPLICATION_REVIEW_REQUIRED' && delivery.application_id
                    ? applicationReviewEmail(delivery, Boolean(mockTransports)) : undefined;
                outcome = await transport(normalized.join(','), subject, body, 'payverify-settlement-' + outbox_id, html);
            } catch {
                outcome = { status: 'reconciliation_required' };
            }
        }

        await sequelize.query(
            `UPDATE public.settlement_notification_deliveries
             SET status = :status, provider_reference = :reference, updated_at = now()
             WHERE outbox_id = :outbox_id AND channel = :channel
               AND status = 'dispatching' AND attempts = :attempts`,
            {
                replacements: {
                    outbox_id, channel, attempts, reference: outcome.reference ?? null,
                    status: outcome.status === 'pending' && attempts >= 5 ? 'failed' : outcome.status
                }
            }
        );
        processed++;
    }
    return processed;
}

type DeliveryResult = 'delivered' | 'delivery_failed' | undefined;
type DeliveryStatusReaders = Partial<Record<Channel, (reference: string) => Promise<DeliveryResult>>>;

function providerStatusReaders(): DeliveryStatusReaders {
    if (process.env.NODE_ENV !== 'production' || process.env.SETTLEMENT_NOTIFICATIONS_ENABLED !== 'true') return {};
    const readers: DeliveryStatusReaders = {};
    const resendKey = process.env.RESEND_API_KEY;
    const smsKey = process.env.BULKSMSNIGERIA_API_TOKEN;
    const options = (key: string) => ({
        timeout: 10000, maxRedirects: 0,
        headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' }
    });
    if (resendKey) {
        readers.email = async reference => {
            const { data } = await axios.get('https://api.resend.com/emails/' + encodeURIComponent(reference), options(resendKey));
            if (data?.id !== reference || data.object !== 'email') return;
            if (data.last_event === 'delivered') return 'delivered';
            if (['bounced', 'failed', 'suppressed', 'canceled'].includes(data.last_event)) return 'delivery_failed';
        };
    }
    if (smsKey) {
        readers.sms = async reference => {
            const { data } = await axios.get('https://www.bulksmsnigeria.com/api/v2/delivery-reports', {
                ...options(smsKey), params: { message_id: reference }
            });
            const summary = data?.data?.summary;
            if (data?.status !== 'success' || data.data?.message_id !== reference ||
                !Number.isSafeInteger(summary?.total) || summary.total <= 0) return;
            if (summary.delivered === summary.total && summary.pending === 0 && summary.failed === 0) return 'delivered';
            if (summary.pending === 0 && Number.isSafeInteger(summary.failed) && summary.failed > 0 &&
                summary.delivered + summary.failed === summary.total) return 'delivery_failed';
        };
    }
    return readers;
}

export async function reconcileSettlementNotifications(mockReaders?: DeliveryStatusReaders): Promise<number> {
    if (mockReaders && process.env.NODE_ENV !== 'test') throw new Error('Mock status readers require the test environment.');
    const readers = mockReaders ?? providerStatusReaders();
    const channels = Object.keys(readers);
    if (!channels.length) return 0;

    const rows = await sequelize.query<{
        outbox_id: string; channel: Channel; provider_reference: string;
    }>(
        `WITH due AS (
             SELECT d.outbox_id, d.channel
             FROM public.settlement_notification_deliveries d
             JOIN public.settlement_notification_outbox o ON o.id = d.outbox_id
             JOIN public.settlement_notification_context r ON r.id = o.id
             WHERE d.status IN ('accepted','reconciliation_required') AND d.provider_reference IS NOT NULL
               AND d.updated_at < now() - interval '5 minutes' AND d.channel IN (:channels)
               AND (r.gateway_mode = 'live' OR (:testApplications AND o.application_id IS NOT NULL AND r.gateway_mode='test'))
             ORDER BY d.updated_at LIMIT 20 FOR UPDATE OF d SKIP LOCKED
         )
         UPDATE public.settlement_notification_deliveries d SET updated_at = now()
         FROM due WHERE d.outbox_id = due.outbox_id AND d.channel = due.channel
         RETURNING d.outbox_id, d.channel, d.provider_reference`,
        { replacements: { channels, testApplications: Boolean(mockReaders) }, type: QueryTypes.SELECT }
    );

    let confirmed = 0;
    for (const row of rows) {
        let status: DeliveryResult;
        try {
            status = await readers[row.channel]!(row.provider_reference);
        } catch {
            continue;
        }
        if (!status) continue;
        const changes = await sequelize.query(
            `UPDATE public.settlement_notification_deliveries SET status = :status, updated_at = now()
             WHERE outbox_id = :outbox_id AND channel = :channel AND provider_reference = :provider_reference
               AND status IN ('accepted','reconciliation_required')
             RETURNING outbox_id`,
            { replacements: { ...row, status }, type: QueryTypes.SELECT }
        );
        confirmed += changes.length;
    }
    return confirmed;
}
