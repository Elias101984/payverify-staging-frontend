-- PayVerify Phase 3C.2: funding/ledger foundation (schema only).
-- Review and execute on an isolated staging branch ONLY after backup.
-- No funds are assumed available, no advance limits are granted, and no gateway calls occur.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $guard$
DECLARE missing text;
BEGIN
  SELECT string_agg(name, ', ') INTO missing FROM (
    SELECT unnest(ARRAY['merchants','refund_requests','refund_executions']) AS name
  ) t WHERE to_regclass('public.' || name) IS NULL;
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'Missing prerequisite tables: %', missing; END IF;
  IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
             WHERE n.nspname='public' AND c.relname IN
             ('refund_funding_allocations','merchant_refund_fund_sources','merchant_advance_policies',
              'merchant_advance_recoveries','refund_ledger_accounts','refund_ledger_journals','refund_ledger_postings'))
  THEN RAISE EXCEPTION 'One or more Phase 3C.2 tables already exist; migration refused'; END IF;
END $guard$;

-- Source is a verified, legally accessible merchant-related funding pool.
-- Zero by default. No balance is created from historic sales or settlements.
CREATE TABLE public.merchant_refund_fund_sources (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  merchant_id integer NOT NULL REFERENCES public.merchants(id),
  source_type text NOT NULL CHECK (source_type IN ('gateway_available','merchant_prefund','settlement_holdback')),
  external_reference text,
  verified_available_kobo bigint NOT NULL DEFAULT 0 CHECK (verified_available_kobo >= 0),
  reserved_kobo bigint NOT NULL DEFAULT 0 CHECK (reserved_kobo >= 0),
  verified_at timestamptz,
  expires_at timestamptz,
  active boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (reserved_kobo <= verified_available_kobo),
  UNIQUE (id, merchant_id)
);
CREATE INDEX merchant_refund_fund_sources_merchant_idx ON public.merchant_refund_fund_sources(merchant_id);

-- Policies are disabled until explicitly reviewed and enabled.
CREATE TABLE public.merchant_advance_policies (
  merchant_id integer PRIMARY KEY REFERENCES public.merchants(id),
  enabled boolean NOT NULL DEFAULT false,
  per_refund_limit_kobo bigint NOT NULL DEFAULT 0 CHECK (per_refund_limit_kobo >= 0),
  outstanding_limit_kobo bigint NOT NULL DEFAULT 0 CHECK (outstanding_limit_kobo >= 0),
  daily_limit_kobo bigint NOT NULL DEFAULT 0 CHECK (daily_limit_kobo >= 0),
  approved_by integer REFERENCES public.users(id),
  approved_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT enabled OR (approved_by IS NOT NULL AND approved_at IS NOT NULL))
);

CREATE TABLE public.refund_funding_allocations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  refund_request_id bigint NOT NULL REFERENCES public.refund_requests(id),
  merchant_id integer NOT NULL REFERENCES public.merchants(id),
  fund_source_id bigint,
  funding_type text NOT NULL CHECK (funding_type IN ('merchant','platform_advance')),
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved','committed','released','reversed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (fund_source_id,merchant_id) REFERENCES public.merchant_refund_fund_sources(id,merchant_id),
  CHECK ((funding_type='merchant' AND fund_source_id IS NOT NULL) OR
         (funding_type='platform_advance' AND fund_source_id IS NULL)),
  UNIQUE (refund_request_id, fund_source_id, funding_type)
);
CREATE INDEX refund_funding_allocations_merchant_idx ON public.refund_funding_allocations(merchant_id, status);
CREATE UNIQUE INDEX refund_funding_one_advance_per_request
  ON public.refund_funding_allocations(refund_request_id) WHERE funding_type='platform_advance';

CREATE TABLE public.merchant_advance_recoveries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  allocation_id bigint NOT NULL REFERENCES public.refund_funding_allocations(id),
  merchant_id integer NOT NULL REFERENCES public.merchants(id),
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  recovery_method text NOT NULL CHECK (recovery_method IN ('authorized_settlement_offset','merchant_repayment')),
  external_reference text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','reversed')),
  confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (recovery_method,external_reference),
  CHECK (status <> 'confirmed' OR confirmed_at IS NOT NULL)
);
CREATE INDEX merchant_advance_recoveries_allocation_idx ON public.merchant_advance_recoveries(allocation_id);

-- Journal/postings foundation. Accounting service must enforce business events.
CREATE TABLE public.refund_ledger_accounts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code text NOT NULL UNIQUE,
  merchant_id integer REFERENCES public.merchants(id),
  account_type text NOT NULL CHECK (account_type IN ('asset','liability','equity','revenue','expense')),
  currency char(3) NOT NULL DEFAULT 'NGN' CHECK (currency='NGN'),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.refund_ledger_journals (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_key text NOT NULL UNIQUE,
  refund_request_id bigint REFERENCES public.refund_requests(id),
  description text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.refund_ledger_postings (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  journal_id bigint NOT NULL REFERENCES public.refund_ledger_journals(id),
  account_id bigint NOT NULL REFERENCES public.refund_ledger_accounts(id),
  side text NOT NULL CHECK (side IN ('debit','credit')),
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX refund_ledger_postings_journal_idx ON public.refund_ledger_postings(journal_id);

-- Reject changes to journal/posting history. Corrections must be new journals.
CREATE FUNCTION public.prevent_refund_ledger_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Refund ledger history is append-only'; END $$;
CREATE TRIGGER refund_ledger_journals_immutable BEFORE UPDATE OR DELETE ON public.refund_ledger_journals
  FOR EACH ROW EXECUTE FUNCTION public.prevent_refund_ledger_mutation();
CREATE TRIGGER refund_ledger_postings_immutable BEFORE UPDATE OR DELETE ON public.refund_ledger_postings
  FOR EACH ROW EXECUTE FUNCTION public.prevent_refund_ledger_mutation();

-- A deferred constraint checks every affected journal at commit. A journal with
-- no postings is not permitted; all writes must occur in a single transaction.
CREATE FUNCTION public.check_refund_ledger_journal_balanced() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE jid bigint; d numeric; c numeric; n bigint;
BEGIN
  IF TG_TABLE_NAME = 'refund_ledger_journals' THEN
    jid := NEW.id;
  ELSE
    jid := NEW.journal_id;
  END IF;
  SELECT count(*), COALESCE(sum(amount_kobo) FILTER (WHERE side='debit'),0),
         COALESCE(sum(amount_kobo) FILTER (WHERE side='credit'),0)
    INTO n,d,c FROM public.refund_ledger_postings WHERE journal_id=jid;
  IF n < 2 OR d <> c THEN
    RAISE EXCEPTION 'Unbalanced refund ledger journal %: debit %, credit %, postings %',jid,d,c,n;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER refund_ledger_postings_balance
AFTER INSERT ON public.refund_ledger_postings DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.check_refund_ledger_journal_balanced();

CREATE CONSTRAINT TRIGGER refund_ledger_journals_balance
AFTER INSERT ON public.refund_ledger_journals DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.check_refund_ledger_journal_balanced();

COMMIT;
