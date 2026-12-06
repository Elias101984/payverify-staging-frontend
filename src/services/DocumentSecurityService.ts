import sharp from 'sharp';
import { createHash, randomUUID } from 'crypto';
import { MalwareScanService } from './MalwareScanService';

const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 25_000_000;

export type DocumentSecurityErrorCode =
    | 'INVALID_SIZE'
    | 'UNSUPPORTED_FORMAT'
    | 'MIME_MISMATCH'
    | 'MALWARE_DETECTED'
    | 'INVALID_IMAGE'
    | 'IMAGE_LIMIT_EXCEEDED'
    | 'PDF_PROCESSING_UNAVAILABLE'
    | 'SECURITY_INSPECTION_UNAVAILABLE';

export class DocumentSecurityError extends Error {
    constructor(
        public readonly code: DocumentSecurityErrorCode,
        message: string
    ) {
        super(message);
        this.name = 'DocumentSecurityError';
    }
}

export interface SecuredDocument {
    buffer: Buffer;
    filename: string;
    mimeType: 'image/jpeg' | 'image/png';
    size: number;
    sha256: string;
    originalSha256: string;
    scannedAt: string;
}

export class DocumentSecurityService {
    private readonly scanner = new MalwareScanService();

    private validateSize(buffer: Buffer): void {
        if (
            !Buffer.isBuffer(buffer) ||
            buffer.length === 0 ||
            buffer.length > MAX_DOCUMENT_BYTES
        ) {
            throw new DocumentSecurityError(
                'INVALID_SIZE',
                'Document must be between 1 byte and 10 MB.'
            );
        }
    }

    private async inspectMalware(buffer: Buffer): Promise<void> {
        let result;

        try {
            result = await this.scanner.scan(buffer);
        } catch {
            throw new DocumentSecurityError(
                'SECURITY_INSPECTION_UNAVAILABLE',
                'Document security inspection is temporarily unavailable.'
            );
        }

        if (result.status !== 'clean') {
            throw new DocumentSecurityError(
                'MALWARE_DETECTED',
                'Document failed security inspection.'
            );
        }
    }

    async secure(
        input: Buffer,
        declaredMimeType: string
    ): Promise<SecuredDocument> {
        this.validateSize(input);

        // Snapshot input to avoid modification during inspection.
        const original = Buffer.from(input);

        const originalSha256 = createHash('sha256')
            .update(original)
            .digest('hex');

        // Scan before passing untrusted content to image decoders.
        await this.inspectMalware(original);

        // Native dynamic import preserves ESM compatibility
        // when the project compiles to CommonJS.
        let detected: { mime: string; ext: string } | undefined;

        try {
            const importModule = new Function(
                'specifier',
                'return import(specifier)'
            );

            const fileType = await importModule('file-type');

            detected = await fileType.fileTypeFromBuffer(original);
        } catch {
            throw new DocumentSecurityError(
                'SECURITY_INSPECTION_UNAVAILABLE',
                'Document format inspection failed.'
            );
        }

        if (
            !detected ||
            ![
                'image/jpeg',
                'image/png',
                'application/pdf'
            ].includes(detected.mime)
        ) {
            throw new DocumentSecurityError(
                'UNSUPPORTED_FORMAT',
                'Unsupported document format.'
            );
        }

        if (
            typeof declaredMimeType !== 'string' ||
            declaredMimeType.trim().toLowerCase() !== detected.mime
        ) {
            throw new DocumentSecurityError(
                'MIME_MISMATCH',
                'Document content does not match its declared format.'
            );
        }

        if (detected.mime === 'application/pdf') {
            throw new DocumentSecurityError(
                'PDF_PROCESSING_UNAVAILABLE',
                'PDF processing is not currently available.'
            );
        }

        const mimeType = detected.mime as 'image/jpeg' | 'image/png';

        let sanitized: Buffer;

        try {
            const image = sharp(original, {
                failOn: 'warning',
                limitInputPixels: MAX_IMAGE_PIXELS,
                sequentialRead: true,
                animated: false
            });

            const metadata = await image.metadata();

            if (
                !metadata.width ||
                !metadata.height ||
                metadata.width * metadata.height > MAX_IMAGE_PIXELS ||
                (metadata.pages ?? 1) !== 1
            ) {
                throw new DocumentSecurityError(
                    'IMAGE_LIMIT_EXCEEDED',
                    'Document image exceeds permitted limits.'
                );
            }

            const expectedFormat =
                mimeType === 'image/jpeg' ? 'jpeg' : 'png';

            if (metadata.format !== expectedFormat) {
                throw new DocumentSecurityError(
                    'INVALID_IMAGE',
                    'Document image format is invalid.'
                );
            }

            const pipeline = image
                .rotate()
                .toColourspace('srgb')
                .timeout({ seconds: 15 });

            sanitized = mimeType === 'image/jpeg'
                ? await pipeline.jpeg({
                    quality: 90,
                    progressive: false
                }).toBuffer()
                : await pipeline.png({
                    compressionLevel: 6
                }).toBuffer();

        } catch (error) {
            if (error instanceof DocumentSecurityError) {
                throw error;
            }

            throw new DocumentSecurityError(
                'INVALID_IMAGE',
                'Document image could not be safely processed.'
            );
        }

        this.validateSize(sanitized);

        // Inspect the exact bytes that will eventually be stored.
        await this.inspectMalware(sanitized);

        const sha256 = createHash('sha256')
            .update(sanitized)
            .digest('hex');

        const extension =
            mimeType === 'image/jpeg' ? 'jpg' : 'png';

        return {
            buffer: sanitized,
            filename: `${randomUUID()}.${extension}`,
            mimeType,
            size: sanitized.length,
            sha256,
            originalSha256,
            scannedAt: new Date().toISOString()
        };
    }
}