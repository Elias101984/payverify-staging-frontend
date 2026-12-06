BEGIN;

ALTER TABLE public.paystack_charges
ADD COLUMN IF NOT EXISTS gateway_fee_kobo bigint;

ALTER TABLE public.paystack_charges
ADD COLUMN IF NOT EXISTS gateway_fee_verified_at timestamptz;

ALTER TABLE public.paystack_charges
ADD CONSTRAINT paystack_charges_gateway_fee_valid
CHECK (
    gateway_fee_kobo IS NULL
    OR (
        gateway_fee_kobo >= 0
        AND gateway_fee_kobo <= amount_kobo
    )
);

COMMIT;