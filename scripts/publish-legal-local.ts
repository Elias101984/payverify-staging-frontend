import 'dotenv/config';
import { readFileSync } from 'fs';
import { createHash } from 'crypto';
import { QueryTypes } from 'sequelize';
import { sequelize } from '../src/config/db';
import { LOCAL_TEST_AGREEMENT_BANNER } from '../src/services/LegalAcknowledgmentService';

export async function runLegalPublication(args: string[]) {
    const [action, version, termsPath, privacyPath, termsHash, privacyHash] = args;
    if (!['draft', 'publish'].includes(action) || !/^\d+\.\d+(\.\d+)?$/.test(version || '') || !termsPath || !privacyPath) throw new Error('Usage: draft|publish VERSION TERMS_FILE PRIVACY_FILE [TERMS_SHA256 PRIVACY_SHA256]');
    if (process.env.NODE_ENV !== 'development' || process.env.DATABASE_URL || process.env.DB_HOST !== '127.0.0.1' || process.env.DB_NAME !== 'pv_unified_local_v2') throw new Error('Local database only');
    const docs = [{ type: 'terms_of_service', path: termsPath, expected: termsHash }, { type: 'privacy_policy', path: privacyPath, expected: privacyHash }].map(d => {
        const draft = readFileSync(d.path, 'utf8').replace(/^\uFEFF/, '');
        const content = LOCAL_TEST_AGREEMENT_BANNER + '\n\n' + draft;
        if (!draft.trim() || Buffer.byteLength(content) > 250000) throw new Error('Invalid legal content');
        return { ...d, content, hash: createHash('sha256').update(content, 'utf8').digest('hex') };
    });
    if (action === 'publish' && (process.env.PAYVERIFY_APPROVED_LEGAL_PUBLICATION !== 'true' || docs.some(d => d.hash !== d.expected))) throw new Error('Explicit approval and matching reviewed hashes required');
    await sequelize.transaction({ logging: false }, async transaction => {
        const db = await sequelize.query<{db:string;host:string}>('SELECT current_database() AS db, host(inet_server_addr()) AS host', { type: QueryTypes.SELECT, transaction, logging:false });
        if (db[0]?.db !== 'pv_unified_local_v2' || db[0]?.host !== '127.0.0.1') throw new Error('Unexpected database');
        await sequelize.query('LOCK TABLE public.legal_documents IN SHARE ROW EXCLUSIVE MODE', {transaction,logging:false});
        for (const d of docs) {
            const replacements = {type:d.type, version, content:d.content, hash:d.hash};
            const rows = await sequelize.query<{status:string;content_hash:string;content:string}>('SELECT status,content_hash,content FROM public.legal_documents WHERE document_type=:type AND version=:version', {type:QueryTypes.SELECT,replacements,transaction,logging:false});
            if (action === 'draft') {
                if (rows.length) throw new Error('Version already exists');
                await sequelize.query("INSERT INTO public.legal_documents(document_type,version,content,content_hash,status) VALUES (:type,:version,:content,:hash,'draft')", {replacements,transaction,logging:false});
            } else {
                if (rows.length !== 1 || rows[0].status !== 'draft' || rows[0].content_hash !== d.hash || rows[0].content !== d.content) throw new Error('Reviewed draft does not match');
                await sequelize.query("UPDATE public.legal_documents SET status='published',effective_at=now() WHERE document_type=:type AND version=:version AND status='draft'", {replacements,transaction,logging:false});
            }
        }
    });
    return docs.map(d => ({ type: d.type, version, sha256: d.hash }));
}
if (require.main === module) runLegalPublication(process.argv.slice(2)).then(docs => {
    for (const d of docs) console.log(d.type, d.version, d.sha256);
    console.log('Legal operation completed:', process.argv[2]);
}).catch(() => { console.error('Legal operation failed; check configuration, version and approval hashes.'); process.exitCode = 1; }).finally(() => sequelize.close());