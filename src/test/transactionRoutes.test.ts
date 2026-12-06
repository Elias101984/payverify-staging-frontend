import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import transactionRoutes from '../routes/transactionRoutes';
import { Merchant } from '../models/Merchant';
import Transaction from '../models/Transaction';
import { User } from '../models/User';
import SecureSessionService from '../services/SecureSessionService';

const user = { id: 1, email: 'fixture@example.test', role: 'merchant', auth_version: 0, email_verified_at: new Date() };
const { id, email, role } = user;
const token = jwt.sign({ id, email, role, authVersion: 0, sid: '62a0f67c-81e4-4ce7-92b1-84c28e0b5cc6' },
    process.env.JWT_SECRET!, { algorithm: 'HS256', expiresIn: '10m' });

const app = express();
app.use(express.json());
app.use('/api/transactions', transactionRoutes);

beforeEach(() => {
    jest.spyOn(User, 'findByPk').mockResolvedValue(user as User);
    jest.spyOn(SecureSessionService, 'isActive').mockResolvedValue(true);
    jest.spyOn(Merchant, 'findOne').mockResolvedValue({ id: 2 } as Merchant);
    jest.spyOn(Merchant, 'findAll').mockResolvedValue([
        { id: 2, status: 'approved', paystack_subaccount_code: 'ACCT_fixture' } as Merchant
    ]);
});
afterEach(() => jest.restoreAllMocks());

describe('Transactions API', () => {
    it('requires an active session before any merchant data lookup', async () => {
        jest.mocked(SecureSessionService.isActive).mockResolvedValue(false);
        const res = await request(app).get('/api/transactions').set('Authorization', `Bearer ${token}`);
        expect(res.statusCode).toBe(401);
        expect(Merchant.findOne).not.toHaveBeenCalled();
    });

    it('lists transactions scoped to the authenticated merchant', async () => {
        const find = jest.spyOn(Transaction, 'findAndCountAll').mockResolvedValue({ count: 0, rows: [] } as never);
        const res = await request(app).get('/api/transactions').set('Authorization', `Bearer ${token}`);
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual(expect.objectContaining({ count: 0, rows: [] }));
        expect(find).toHaveBeenCalledWith(expect.objectContaining({ where: { merchantId: 2 } }));
    });

    it('creates the transaction under the authenticated merchant', async () => {
        const create = jest.spyOn(Transaction, 'create').mockResolvedValue({ id: 4 } as Transaction);
        const res = await request(app).post('/api/transactions').set('Authorization', `Bearer ${token}`)
            .send({ merchantId: 999, amount: 1234.56, status: 'pending' });
        expect(res.statusCode).toBe(201);
        expect(res.body).toHaveProperty('id', 4);
        expect(create).toHaveBeenCalledWith(expect.objectContaining({ merchantId: 2, amount: 1234.56 }));
    });

    it('blocks transaction creation for a suspended merchant with an active session', async () => {
        jest.mocked(Merchant.findAll).mockResolvedValue([{ id: 2, status: 'suspended' } as Merchant]);
        const create = jest.spyOn(Transaction, 'create');
        const res = await request(app).post('/api/transactions').set('Authorization', `Bearer ${token}`)
            .send({ amount: 1234.56, status: 'pending' });
        expect(res.statusCode).toBe(403);
        expect(res.body.code).toBe('MERCHANT_SUSPENDED');
        expect(create).not.toHaveBeenCalled();
    });
});
