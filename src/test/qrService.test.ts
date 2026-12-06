import { generateQRCode } from '../services/qrService';
import { Merchant } from '../models/Merchant';
import jwt from 'jsonwebtoken';
import QRCode from 'qrcode';
import { uploadToCloudinary } from '../utils/cloudinaryUploader';
import { sequelize } from '../config/db';

jest.mock('../models/Merchant');
jest.mock('jsonwebtoken');
jest.mock('qrcode');
jest.mock('../utils/cloudinaryUploader');

describe('QR Code Generation', () => {
    let req: any, res: any;

    beforeEach(() => {
        req = {
            user: { id: 1 },
            body: { amount: 100, description: "Fixture order" },
        };
        res = {
            status: jest.fn().mockReturnThis(),
            json: jest.fn(),
        };

        jest.clearAllMocks();
    });

    it('should generate and upload QR code successfully', async () => {
        const mockMerchant = {
            id: 101,
            name: 'TestBiz',
            account_number: '1234567890',
            bank_name: 'TestBank',
            save: jest.fn()
        };

        (Merchant.findOne as jest.Mock).mockResolvedValue(mockMerchant);
        (jwt.sign as jest.Mock).mockReturnValue('mock.jwt.token');
        (QRCode.toBuffer as jest.Mock).mockResolvedValue(Buffer.from('mockQR'));
        (uploadToCloudinary as jest.Mock).mockResolvedValue('https://mock.qr.url/image.png');

        await generateQRCode(req, res);

        expect(Merchant.findOne).toHaveBeenCalledWith({ where: { userId: 1 } });
        expect(QRCode.toBuffer).toHaveBeenCalled();
        expect(uploadToCloudinary).toHaveBeenCalled();
        expect(mockMerchant.save).toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(201);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ qrUrl: 'https://mock.qr.url/image.png', amount: 100 }));
    });

    it('should return 401 if user is unauthorized', async () => {
        req.user = {};

        await generateQRCode(req, res);

        expect(res.status).toHaveBeenCalledWith(401);
        expect(res.json).toHaveBeenCalledWith({ message: 'Unauthorized user' });
    });

    it('uses masked settlement details when the merchant stores no plaintext account number', async () => {
        const query = jest.spyOn(sequelize, 'query').mockResolvedValue([{ account_last_four: '0010' }] as never);
        try {
            jest.mocked(Merchant.findOne).mockResolvedValue({
                id: 101, name: 'Fixture merchant', account_number: null,
                bank_name: 'Fixture bank', paystack_subaccount_code: 'ACCT_fixture', save: jest.fn()
            } as unknown as Merchant);
            jest.mocked(jwt.sign as jest.Mock).mockReturnValue('mock.jwt.token');
            (QRCode.toBuffer as jest.Mock).mockResolvedValue(Buffer.from('mockQR'));
            jest.mocked(uploadToCloudinary).mockResolvedValue('https://mock.qr.url/image.png');
            await generateQRCode(req, res);
            expect(res.status).toHaveBeenCalledWith(201);
            expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ accountNumber: '****0010' }));
        } finally {
            query.mockRestore();
        }
    });

    it('should return 404 if merchant not found', async () => {
        (Merchant.findOne as jest.Mock).mockResolvedValue(null);

        await generateQRCode(req, res);

        expect(res.status).toHaveBeenCalledWith(404);
        expect(res.json).toHaveBeenCalledWith({ message: 'Merchant not found' });
    });

    it('should handle internal errors and return 500', async () => {
        (Merchant.findOne as jest.Mock).mockRejectedValue(new Error('DB error'));

        await generateQRCode(req, res);

        expect(res.status).toHaveBeenCalledWith(500);
        expect(res.json).toHaveBeenCalledWith({ message: 'QR generation failed' });
    });
});
