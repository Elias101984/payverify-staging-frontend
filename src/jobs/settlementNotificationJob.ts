import 'dotenv/config';
import { sequelize } from '../config/db';
import {
    processSettlementNotifications, reconcileSettlementNotifications
} from '../services/SettlementNotificationWorker';

const INTERVAL_MS = 30000;

let stopping = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let running: Promise<void> | undefined;

async function tick(): Promise<void> {
    if (stopping) return;

    try {
        const count = await processSettlementNotifications();

        const confirmed = await reconcileSettlementNotifications();
        if (confirmed > 0) console.log('[Settlement notifications] Delivery results:', confirmed);
        if (count > 0) {
            console.log('[Settlement notifications] Processed:', count);
        }
    } catch {
        console.error('[Settlement notifications] Processing failed.');
    } finally {
        if (!stopping) {
            timer = setTimeout(startTick, INTERVAL_MS);
        }
    }
}

function startTick(): void {
    running = tick();
}

async function shutdown(): Promise<void> {
    if (stopping) return;

    stopping = true;

    if (timer) clearTimeout(timer);

    await running;
    await sequelize.close();

    console.log('[Settlement notifications] Stopped.');
}

async function main(): Promise<void> {
    if (process.env.NODE_ENV !== 'production' ||
        process.env.SETTLEMENT_NOTIFICATIONS_ENABLED !== 'true') return;

    await sequelize.authenticate();
    process.once('SIGINT', () => void shutdown());
    process.once('SIGTERM', () => void shutdown());

    console.log('[Settlement notifications] Started.');
    console.log('[Settlement notifications] Interval: 30 seconds');

    startTick();
}

main().catch(async () => {
    console.error('Notification job startup failed.');
    await sequelize.close();
    process.exitCode = 1;
});