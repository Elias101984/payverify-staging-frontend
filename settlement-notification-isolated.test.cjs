const { test } = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;
process.env.DB_HOST = '127.0.0.1';
require('ts-node').register({ transpileOnly: true });

const { sequelize } = require('./src/config/db.ts');
const { processSettlementNotifications } = require('./src/services/SettlementNotificationWorker.ts');

test('settlement dispatch is disabled by default in tests', async context => {
    const query = context.mock.method(sequelize, 'query', () => {
        throw new Error('Disabled dispatch must not query the database');
    });
    assert.equal(await processSettlementNotifications(), 0);
    assert.equal(query.mock.callCount(), 0);
});

test('email acceptance is retained when SMS throttles and later times out', async context => {
    const merchant = {
        outbox_id: '42',
        event_type: 'APPROVED',
        request_id: '62a0f67c-81e4-4ce7-92b1-84c28e0b5cc6',
        recipient_type: 'merchant',
        email: 'merchant@example.test',
        phone: '08012345678'
    };
    const states = {
        email: { status: 'pending', attempts: 0 },
        sms: { status: 'pending', attempts: 0 }
    };
    let retryDue = false;

    context.mock.method(sequelize, 'query', async (sql, options) => {
        if (sql.includes('WITH claimed')) {
            const channel = options.replacements.channels.find(name =>
                states[name].status === 'pending' && (!states[name].attempts || retryDue));
            if (!channel) return [];
            const state = states[channel];
            state.status = 'dispatching';
            state.attempts++;
            return [{ ...merchant, channel, attempts: state.attempts }];
        }
        if (sql.includes("SET status = :status")) {
            const { channel, status, reference, attempts } = options.replacements;
            assert.equal(states[channel].status, 'dispatching');
            assert.equal(states[channel].attempts, attempts);
            Object.assign(states[channel], { status, reference });
        }
        return [];
    });

    let emails = 0;
    let texts = 0;
    const transports = {
        email: async (to, subject, body, key) => {
            emails++;
            assert.equal(to, merchant.email);
            assert.match(subject, /ownership approved/);
            assert.ok(body.includes(merchant.request_id));
            assert.equal(key, 'payverify-settlement-42');
            return { status: 'accepted', reference: 'mock-email' };
        },
        sms: async to => {
            texts++;
            assert.equal(to, '2348012345678');
            if (texts === 1) return { status: 'pending' };
            throw new Error('Simulated ambiguous provider response');
        }
    };

    assert.equal(await processSettlementNotifications(transports), 2);
    assert.deepEqual(states.email, { status: 'accepted', attempts: 1, reference: 'mock-email' });
    assert.equal(states.sms.status, 'pending');
    assert.equal(await processSettlementNotifications(transports), 0);
    retryDue = true;
    assert.equal(await processSettlementNotifications(transports), 1);
    assert.equal(states.sms.status, 'reconciliation_required');
    assert.equal(await processSettlementNotifications(transports), 0);
    assert.equal(emails, 1);
    assert.equal(texts, 2);
});
