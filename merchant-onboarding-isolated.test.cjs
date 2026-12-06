const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;
process.env.DB_HOST = '127.0.0.1';
require('ts-node').register({ transpileOnly: true });

const { sequelize } = require('./src/config/db.ts');
const { assertCurrentLegalAcknowledgments } = require('./src/services/LegalAcknowledgmentService.ts');
const { validateMerchantEligibility } = require('./src/services/MerchantOnboardingPolicy.ts');

const document = (document_type, content, acknowledged) => ({
    document_type,
    content,
    content_hash: createHash('sha256').update(content).digest('hex'),
    acknowledged
});

test('legal enforcement requires both intact current documents and their acknowledgments', async context => {
    const terms = document('terms_of_service', 'Fixture terms version 2', false);
    const privacy = document('privacy_policy', 'Fixture privacy version 1', true);
    let docs = [terms];
    context.mock.method(sequelize, 'query', async (_sql, options) => {
        assert.equal(options.replacements.userId, 11);
        return docs;
    });

    await assert.rejects(assertCurrentLegalAcknowledgments(11), { code: 'LEGAL_DOCUMENTS_UNAVAILABLE' });
    docs = [terms, privacy];
    await assert.rejects(assertCurrentLegalAcknowledgments(11), { code: 'LEGAL_ACKNOWLEDGMENT_REQUIRED' });
    terms.acknowledged = true;
    await assert.doesNotReject(assertCurrentLegalAcknowledgments(11));
    terms.content = 'Fixture changed after hashing';
    await assert.rejects(assertCurrentLegalAcknowledgments(11), { code: 'LEGAL_DOCUMENTS_UNAVAILABLE' });
});

test('eligibility requires both affirmative attestations at the current policy version', () => {
    const valid = {
        ageEligibilityConfirmed: true,
        authorizedRepresentativeConfirmed: true,
        eligibilityVersion: '1.0'
    };
    assert.equal(validateMerchantEligibility(valid), null);
    assert.match(validateMerchantEligibility({ ...valid, ageEligibilityConfirmed: 'true' }), /18 years/);
    assert.match(validateMerchantEligibility({ ...valid, authorizedRepresentativeConfirmed: false }), /authorized/);
    assert.match(validateMerchantEligibility({ ...valid, eligibilityVersion: '0.9' }), /current/);
});
