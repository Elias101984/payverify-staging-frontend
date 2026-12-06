BEGIN;

-- PAYVERIFY_LEGAL_DOCUMENT_CONTENT_V1

ALTER TABLE public.legal_documents
    ADD COLUMN IF NOT EXISTS content TEXT;

ALTER TABLE public.legal_documents
    ADD CONSTRAINT legal_documents_published_content_check
    CHECK (
        status <> 'published'
        OR (
            content IS NOT NULL
            AND LENGTH(BTRIM(content)) > 0
        )
    );

CREATE OR REPLACE FUNCTION
    public.protect_published_legal_document()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF OLD.status IN ('published', 'retired') THEN
            RAISE EXCEPTION
                'Published legal documents cannot be deleted';
        END IF;

        RETURN OLD;
    END IF;

    IF OLD.status IN ('published', 'retired') THEN
        IF NEW.content IS DISTINCT FROM OLD.content
            OR NEW.content_hash IS DISTINCT FROM OLD.content_hash
            OR NEW.version IS DISTINCT FROM OLD.version
            OR NEW.document_type IS DISTINCT FROM OLD.document_type
            OR NEW.effective_at IS DISTINCT FROM OLD.effective_at
            OR NEW.id IS DISTINCT FROM OLD.id
            OR NEW.created_at IS DISTINCT FROM OLD.created_at
        THEN
            RAISE EXCEPTION
                'Published legal document content is immutable';
        END IF;

        IF OLD.status = 'retired'
            AND NEW.status <> 'retired'
        THEN
            RAISE EXCEPTION
                'Retired legal documents cannot be republished';
        END IF;

        IF NEW.status = 'draft' THEN
            RAISE EXCEPTION
                'Published documents cannot return to draft';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS
    protect_published_legal_document_trigger
ON public.legal_documents;

CREATE TRIGGER protect_published_legal_document_trigger
BEFORE UPDATE OR DELETE
ON public.legal_documents
FOR EACH ROW
EXECUTE FUNCTION public.protect_published_legal_document();

COMMIT;