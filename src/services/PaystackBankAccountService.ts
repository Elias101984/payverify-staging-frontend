import axios from 'axios';

export function isTemporaryBankResolutionFailure(error: unknown): boolean {
    if (!axios.isAxiosError(error)) return false;
    const status = error.response?.status;
    return status === 429 || (status !== undefined && status >= 500) ||
        (!status && ['ECONNABORTED', 'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EAI_AGAIN', 'ENOTFOUND'].includes(error.code ?? ''));
}

export function settlementPaystackKey(): string | null {
    const mode = process.env.NODE_ENV === 'production' ? 'live' : 'test';
    const key = process.env.PAYSTACK_SECRET_KEY ?? '';
    return new RegExp(`^sk_${mode}_[A-Za-z0-9]+$`).test(key) ? key : null;
}

export async function resolvePaystackBankAccount(key: string, accountNumber: string, bankCode: string) {
    const { data: response } = await axios.get('https://api.paystack.co/bank/resolve', {
        headers: { Authorization: `Bearer ${key}` },
        params: { account_number: accountNumber, bank_code: bankCode },
        timeout: 10000,
        maxRedirects: 0
    });
    const accountName = response?.data?.account_name;
    return response?.status === true && String(response.data?.account_number) === accountNumber &&
        typeof accountName === 'string' && accountName.trim() ? accountName : null;
}

export function isBusinessAccountMatch(ownership: string, accountName: string, businessName: string): boolean {
    const normalize = (value: string) => value.normalize('NFKC').toUpperCase().replace(/\s+/g, ' ').trim();
    return ownership === 'business' && normalize(accountName) === normalize(businessName);
}
