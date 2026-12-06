import { randomUUID } from 'crypto';
import cloudinary from '../config/cloudinary';

import {
    DocumentSecurityService
} from './DocumentSecurityService';

import {
    DocumentEncryptionService
} from './DocumentEncryptionService';

export interface DocumentOwnerContext {
    merchantId: string;
    requestId: string;
}

export interface StoredOwnershipDocument {
    documentId: string;
    merchantId: string;
    requestId: string;
    assetId: string;
    publicId: string;
    resourceType: 'raw';
    deliveryType: 'authenticated';
    mimeType: 'image/jpeg' | 'image/png';
    size: number;
    sha256: string;
    originalSha256: string;
    iv: string;
    authTag: string;
    keyVersion: string;
    scannedAt: string;
    storedAt: string;
}

export interface PrivateStorageProvider {
    upload(
        ciphertext: Buffer,
        publicId: string
    ): Promise<{
        assetId: string;
        publicId: string;
    }>;
}

export class CloudinaryPrivateStorageProvider
    implements PrivateStorageProvider {

    async upload(
        ciphertext: Buffer,
        publicId: string
    ): Promise<{
        assetId: string;
        publicId: string;
    }> {
        return new Promise((resolve, reject) => {

            const stream = cloudinary.uploader.upload_stream(
                {
                    public_id: publicId,
                    resource_type: 'raw',
                    type: 'authenticated',
                    overwrite: false,
                    unique_filename: false,
                    use_filename: false,
                    timeout: 30000
                },
                (error, result) => {

                    if (
                        error ||
                        !result ||
                        !result.asset_id ||
                        result.public_id !== publicId ||
                        result.resource_type !== 'raw' ||
                        result.type !== 'authenticated'
                    ) {
                        reject(
                            new Error(
                                'Private document storage failed'
                            )
                        );
                        return;
                    }

                    resolve({
                        assetId: result.asset_id,
                        publicId: result.public_id
                    });
                }
            );

            stream.on('error', () => {
                reject(
                    new Error(
                        'Private document storage failed'
                    )
                );
            });

            stream.end(ciphertext);
        });
    }
}

export class PrivateDocumentStorageService {

    constructor(
        private readonly encryption: DocumentEncryptionService,
        private readonly provider: PrivateStorageProvider =
            new CloudinaryPrivateStorageProvider(),
        private readonly security = new DocumentSecurityService()
    ) {}

    private validateOwner(
        owner: DocumentOwnerContext
    ): void {

        if (
            !owner ||
            typeof owner.merchantId !== 'string' ||
            typeof owner.requestId !== 'string' ||
            !/^[A-Za-z0-9_-]{1,128}$/.test(owner.merchantId) ||
            !/^[A-Za-z0-9_-]{1,128}$/.test(owner.requestId)
        ) {
            throw new Error(
                'Invalid ownership document context'
            );
        }
    }

    async store(
        original: Buffer,
        declaredMimeType: string,
        owner: DocumentOwnerContext
    ): Promise<StoredOwnershipDocument> {

        this.validateOwner(owner);

        const documentId = randomUUID();

        const merchantId = owner.merchantId;
        const requestId = owner.requestId;

        const context = JSON.stringify([
            merchantId,
            requestId,
            documentId
        ]);

        const secured = await this.security.secure(
            original,
            declaredMimeType
        );

        const encrypted = this.encryption.encrypt(
            secured.buffer,
            context
        );

        const publicId =
            `payverify/ownership/${documentId}.enc`;

        const stored = await this.provider.upload(
            encrypted.ciphertext,
            publicId
        );

        if (
            !stored.assetId ||
            stored.publicId !== publicId
        ) {
            throw new Error(
                'Invalid private storage response'
            );
        }

        return {
            documentId,
            merchantId,
            requestId,
            assetId: stored.assetId,
            publicId: stored.publicId,
            resourceType: 'raw',
            deliveryType: 'authenticated',
            mimeType: secured.mimeType,
            size: secured.size,
            sha256: secured.sha256,
            originalSha256: secured.originalSha256,
            iv: encrypted.iv,
            authTag: encrypted.authTag,
            keyVersion: encrypted.keyVersion,
            scannedAt: secured.scannedAt,
            storedAt: new Date().toISOString()
        };
    }
}