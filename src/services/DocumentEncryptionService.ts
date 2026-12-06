import {
    createCipheriv,
    createDecipheriv,
    randomBytes
} from 'crypto';

export interface EncryptedDocument {
    ciphertext: Buffer;
    iv: string;
    authTag: string;
    keyVersion: string;
}

export class DocumentEncryptionService {
    private readonly key: Buffer;

    private readonly maxBytes = 10 * 1024 * 1024;

    constructor(
        private readonly keyVersion: string,
        encodedKey: string
    ) {
        if (!/^[A-Za-z0-9_-]{1,32}$/.test(keyVersion)) {
            throw new Error('Invalid encryption key version');
        }

        if (
            typeof encodedKey !== 'string' ||
            !/^[A-Za-z0-9+/]{43}=$/.test(encodedKey)
        ) {
            throw new Error('Invalid document encryption key');
        }

        this.key = Buffer.from(encodedKey, 'base64');

        if (
            this.key.length !== 32 ||
            this.key.toString('base64') !== encodedKey
        ) {
            throw new Error('Invalid document encryption key');
        }
    }

    private validateContext(context: string): void {
        if (
            typeof context !== 'string' ||
            context.length === 0 ||
            Buffer.byteLength(context, 'utf8') > 1024
        ) {
            throw new Error('Invalid document encryption context');
        }
    }

    private aad(context: string): Buffer {
        return Buffer.from(
            JSON.stringify([
                'payverify-ownership-document-v1',
                this.keyVersion,
                context
            ]),
            'utf8'
        );
    }

    encrypt(
        document: Buffer,
        context: string
    ): EncryptedDocument {
        this.validateContext(context);

        if (
            !Buffer.isBuffer(document) ||
            document.length === 0 ||
            document.length > this.maxBytes
        ) {
            throw new Error('Invalid document size');
        }

        const iv = randomBytes(12);

        const cipher = createCipheriv(
            'aes-256-gcm',
            this.key,
            iv,
            { authTagLength: 16 }
        );

        cipher.setAAD(this.aad(context));

        const ciphertext = Buffer.concat([
            cipher.update(document),
            cipher.final()
        ]);

        return {
            ciphertext,
            iv: iv.toString('hex'),
            authTag: cipher.getAuthTag().toString('hex'),
            keyVersion: this.keyVersion
        };
    }

    decrypt(
        encrypted: EncryptedDocument,
        context: string
    ): Buffer {
        this.validateContext(context);

        if (
            encrypted.keyVersion !== this.keyVersion ||
            !Buffer.isBuffer(encrypted.ciphertext) ||
            encrypted.ciphertext.length === 0 ||
            encrypted.ciphertext.length > this.maxBytes ||
            !/^[a-f0-9]{24}$/.test(encrypted.iv) ||
            !/^[a-f0-9]{32}$/.test(encrypted.authTag)
        ) {
            throw new Error('Invalid encrypted document');
        }

        try {
            const decipher = createDecipheriv(
                'aes-256-gcm',
                this.key,
                Buffer.from(encrypted.iv, 'hex'),
                { authTagLength: 16 }
            );

            decipher.setAAD(this.aad(context));

            decipher.setAuthTag(
                Buffer.from(encrypted.authTag, 'hex')
            );

            return Buffer.concat([
                decipher.update(encrypted.ciphertext),
                decipher.final()
            ]);

        } catch {
            throw new Error(
                'Document authentication failed'
            );
        }
    }
}