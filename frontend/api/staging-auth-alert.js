import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';

const operations = new Set(['login', 'verify-email', 'login/verify-code']);
const backend = 'https://payverify-staging.onrender.com';

export default async function handler(req, res) {
    const operation = req.query.operation;
    if (req.method !== 'POST' || !operations.has(operation) ||
        req.headers.host !== 'payverify-staging-frontend.vercel.app') {
        return res.status(404).end();
    }

    const headers = new Headers();
    for (const name of ['content-type', 'cookie', 'origin', 'referer', 'user-agent', 'sec-ch-ua-model']) {
        if (typeof req.headers[name] === 'string') headers.set(name, req.headers[name]);
    }

    const ip = String(req.headers['x-vercel-forwarded-for'] || '').trim();
    const secret = process.env.LOGIN_ALERT_PROXY_SECRET;
    if (secret && isIP(ip)) {
        const timestamp = String(Date.now());
        const signature = createHmac('sha256', secret).update([timestamp, '/api/auth/' + operation, ip].join('\n')).digest('hex');
        headers.set('x-payverify-alert-ip', ip);
        headers.set('x-payverify-alert-time', timestamp);
        headers.set('x-payverify-alert-signature', signature);
    }

    try {
        const body = typeof req.body === 'string' || Buffer.isBuffer(req.body) ? req.body : JSON.stringify(req.body ?? {});
        const upstream = await fetch(backend + '/api/auth/' + operation, {
            method: 'POST', headers, body, redirect: 'manual', signal: AbortSignal.timeout(25000),
        });
        for (const name of ['content-type', 'cache-control', 'retry-after', 'ratelimit', 'ratelimit-policy']) {
            const value = upstream.headers.get(name);
            if (value) res.setHeader(name, value);
        }
        const cookies = upstream.headers.getSetCookie();
        if (cookies.length) res.setHeader('set-cookie', cookies);
        return res.status(upstream.status).send(Buffer.from(await upstream.arrayBuffer()));
    } catch {
        return res.status(502).json({ message: 'Sign-in service is temporarily unavailable.' });
    }
}
