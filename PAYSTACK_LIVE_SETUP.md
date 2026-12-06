# Paystack live-payment checklist

## 1. Apply the database update

Apply all current SQL migrations against the same PostgreSQL database used by
the API:

```powershell
npm run migrate:local
```

The runner uses the existing `.env` database settings and does not require the
`psql` command to be installed. The migrations are idempotent and include both
the Paystack payment-session columns and the refund/dispute operations tables.

## 2. Configure the webhook

In both the Paystack Test and Live dashboards, set the webhook URL to:

`https://YOUR-PUBLIC-API/api/webhooks/paystack`

Paystack cannot deliver webhooks to `localhost`. PayVerify therefore also
verifies a pending reference from the server when the receipt or order page is
refreshed. The signed webhook remains the primary production path.

## 3. Inspect LB Vision's local configuration

With the local PostgreSQL configuration loaded into the session, set
`LB_VISION_MERCHANT_ID` to the confirmed merchant ID and run:

```powershell
npm run setup:lb-vision-subaccount
```

The command uses a read-only transaction and reports whether a subaccount is
linked, the fee bearer, and the effective policy inputs. Use the merchant
settlement workflow for provisioning or replacement. Keep
`SETTLEMENT_OWNERSHIP_LIVE_ENABLED` and
`SETTLEMENT_ACTIVATION_LIVE_ENABLED` disabled until live activation is authorized.

## 4. Optional SMS receipts

Set all three values to enable SMS receipts:

```text
TWILIO_ACCOUNT_SID=<value>
TWILIO_AUTH_TOKEN=<value>
TWILIO_FROM_PHONE=<sender number>
```

Without them, payment still succeeds and customers can print the receipt.

## 5. Settlement status

`Payment: PAID` means Paystack has verified the charge. Settlement remains
pending until Paystack's Settlement API lists that transaction in a settlement.

Set `SETTLEMENT_RECONCILIATION_MODE=test` on the local backend with its Paystack
test key. Set `SETTLEMENT_RECONCILIATION_MODE=live` on the production backend
with its live key. Leave the variable unset or set it to `off` to disable
scheduled polling. Restart the backend after changing the environment.
The worker checks paid transactions with matching checkout routing at startup
and repeats every five minutes. The existing charge webhook continues to
confirm payment receipt. The settlement worker confirms payouts from Paystack's
settlement batches. A local test key cannot confirm live payments, and legacy
payments without a saved checkout route are excluded from the scheduled lookup.
`Settlement: CONFIRMED` is Paystack's payout record; it is not an independent
bank-statement confirmation.

## 6. Refunds, disputes and cancellations

- The signed webhook records Paystack dispute create/reminder/resolution events
  and refund status events for the new dashboard operations centre.
- Pending or approved orders can be cancelled before Paystack checkout starts.
- Paid/completed orders cannot be cancelled; use the controlled refund flow.
- Cancelling an unpaid order expires its local payment intent and invoice so
  the PayVerify payment link cannot be initialized again.
