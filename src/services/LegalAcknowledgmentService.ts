import { createHash } from 'crypto';
import { QueryTypes, Transaction } from 'sequelize';
import { sequelize } from '../config/db';

// PAYVERIFY_LEGAL_ENFORCEMENT_V1
export class LegalRequirementError extends Error {
    constructor(public readonly code: string, public readonly status: number) {
        super(code === 'LEGAL_ACKNOWLEDGMENT_REQUIRED'
            ? 'Review and acknowledge the current legal agreements.'
            : 'Required legal agreements are temporarily unavailable.');
    }
}

export const LOCAL_TEST_AGREEMENT_BANNER = 'LOCAL TEST — PayVerify agreement. The legal operating entity, registered address and official contact information are pending confirmation. For local testing only.';

type LegalScope = 'onboarding' | 'live';
type LegalDocument = {
    id: string; document_type: string; version: string; content: string; content_hash: string; effective_at: string;
};

function currentLegalDocumentSelection(scope: LegalScope) {
    const permitLocal = scope === 'onboarding' && process.env.NODE_ENV === 'development' &&
        !process.env.DATABASE_URL && process.env.DB_HOST === '127.0.0.1' && process.env.DB_NAME === 'pv_unified_local_v2';
    return {
        permitLocal,
        sql: `SELECT DISTINCT ON (document_type) id::text AS id, document_type, version, content,
                    content_hash, effective_at
             FROM public.legal_documents WHERE status = 'published'
               AND effective_at <= statement_timestamp()
               AND document_type IN ('terms_of_service', 'privacy_policy')
               AND (upper(ltrim(content)) LIKE 'LOCAL TEST%') =
                   (CASE WHEN :permitLocal THEN current_database() = 'pv_unified_local_v2'
                        AND COALESCE(host(inet_server_addr()) = '127.0.0.1', false) ELSE false END)
             ORDER BY document_type, effective_at DESC, id DESC`
    };
}

function assertLegalIntegrity(docs: LegalDocument[], permitLocal: boolean) {
    if (docs.some(d => !d.content ||
        (!permitLocal && d.content.trimStart().toUpperCase().startsWith('LOCAL TEST')) ||
        createHash('sha256').update(d.content, 'utf8').digest('hex') !== d.content_hash)) {
        throw new LegalRequirementError('LEGAL_DOCUMENTS_UNAVAILABLE', 503);
    }
}

export async function getCurrentLegalDocuments(transaction?: Transaction) {
    const { sql, permitLocal } = currentLegalDocumentSelection('onboarding');
    const docs = await sequelize.query<LegalDocument>(sql, {
        type: QueryTypes.SELECT, transaction, replacements: { permitLocal }
    });
    assertLegalIntegrity(docs, permitLocal);
    return docs;
}

export async function assertCurrentLegalAcknowledgments(
    userId: number, transaction?: Transaction, scope: LegalScope = 'onboarding'
): Promise<void> {
    if (transaction) {
        await sequelize.query('LOCK TABLE public.legal_documents IN SHARE MODE', { transaction });
    }
    const { sql, permitLocal } = currentLegalDocumentSelection(scope);
    const docs = await sequelize.query<LegalDocument & { acknowledged: boolean }>(
        `SELECT d.*, EXISTS (SELECT 1 FROM public.user_legal_acknowledgments a
            WHERE a.user_id = :userId AND a.legal_document_id = d.id::bigint
            AND a.acknowledgment_type = CASE WHEN d.document_type = 'terms_of_service'
                THEN 'terms_acceptance' ELSE 'privacy_acknowledgment' END) AS acknowledged
         FROM (${sql}) d`,
        { type: QueryTypes.SELECT, replacements: { userId, permitLocal }, transaction });
    assertLegalIntegrity(docs, permitLocal);
    if (docs.length !== 2) throw new LegalRequirementError('LEGAL_DOCUMENTS_UNAVAILABLE', 503);
    if (docs.some(d => !d.acknowledged)) throw new LegalRequirementError('LEGAL_ACKNOWLEDGMENT_REQUIRED', 403);
}
