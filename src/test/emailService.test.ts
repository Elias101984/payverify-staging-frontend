import * as emailService from '../services/emailService';
import { createAuditLog } from '../services/auditService';
import { Resend } from 'resend';

jest.mock('../services/auditService');

const send = (Resend as unknown as jest.Mock).mock.results[0].value.emails.send as jest.Mock;

describe('sendConfirmationEmail', () => {
    afterEach(() => send.mockReset());

    it('sends confirmation through Resend and audits acceptance', async () => {
        send.mockResolvedValue({ data: { id: 'fixture-accepted' }, error: null });
        await emailService.sendConfirmationEmail('test@example.test', 'Fixture subject', '<p>Fixture content</p>');
        expect(send).toHaveBeenCalledWith(expect.objectContaining({
            to: 'test@example.test',
            from: 'PayVerify <fixture@example.test>',
            subject: 'Fixture subject',
            html: expect.stringContaining('Fixture content')
        }));
        expect(createAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'EMAIL_CONF_SENT' }));
    });

    it('reports provider rejection to its caller', async () => {
        send.mockResolvedValue({ data: null, error: { message: 'Rejected fixture' } });
        await expect(emailService.sendConfirmationEmail('test@example.test', 'Fixture failure', 'Fixture content'))
            .rejects.toThrow('Failed to send confirmation email');
    });
});
