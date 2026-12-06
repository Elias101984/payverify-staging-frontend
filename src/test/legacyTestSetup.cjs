Object.assign(process.env, {
    NODE_ENV: 'test',
    DATABASE_URL: '',
    DB_HOST: '127.0.0.1',
    DB_NAME: 'payverify_jest_unavailable',
    DB_USER: '',
    DB_PASS: '',
    JWT_SECRET: 'isolated-jest-signing-fixture',
    PAYSTACK_SECRET_KEY: '',
    RESEND_API_KEY: 're_isolated_fixture',
    EMAIL_FROM: 'PayVerify <fixture@example.test>',
    SENDGRID_API_KEY: '',
    SETTLEMENT_ACTIVATION_LIVE_ENABLED: 'false',
    SETTLEMENT_OWNERSHIP_LIVE_ENABLED: 'false',
    SETTLEMENT_NOTIFICATIONS_ENABLED: 'false'
});

jest.spyOn(require('pg').Client.prototype, 'connect').mockImplementation(() => {
    throw new Error('Legacy Jest tests use database doubles.');
});

jest.mock('resend', () => ({
    Resend: jest.fn().mockImplementation(() => ({
        emails: { send: jest.fn() }
    }))
}));
