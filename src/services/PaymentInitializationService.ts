import { PaymentReconciliationService } from './PaymentReconciliationService';
import { isCheckoutExpired } from './CheckoutExpiryPolicy';
import crypto from "crypto";
import { Invoice } from "../models/Invoice";
import Merchant from "../models/Merchant";
import { PaymentIntent } from "../models/PaymentIntent";
import { PaystackService } from "./PaystackService";
import { CheckoutReservationService } from "./CheckoutReservationService";
import { sequelize } from "../config/db";

const paystack = new PaystackService();

export class PaymentInitializationService {
    async initializeInvoicePayment(payload: {
        invoiceId: number;
        email?: string;
        phone?: string;
    }) {
        // Validate configuration before reserving financial records.
        paystack.assertConfigured();

        const currentGatewayEnvironment =
            paystack.getGatewayEnvironment();

        const { invoiceId } = payload;
        const receiptEmail = String(payload.email || '').trim() || null;
        const receiptPhone = String(payload.phone || '').trim() || null;

        const invoice = await Invoice.findByPk(invoiceId);

        if (!invoice) {
            throw new Error("Invoice not found");
        }

        if (invoice.status === "paid") {
            throw new Error("Invoice already paid");
        }

        if (invoice.status === "cancelled") {
            throw new Error(
                "This order was cancelled and can no longer be paid. Create a new order."
            );
        }

        const amountNaira = Number(invoice.amount);

        if (!Number.isFinite(amountNaira) || amountNaira <= 0) {
            throw new Error("Invalid invoice amount");
        }

        const paymentIntentId =
            String(invoice.payment_intent_id || "").trim();

        if (!paymentIntentId) {
            throw new Error("Invoice payment intent is missing");
        }

        const paymentIntent =
            await PaymentIntent.findByPk(paymentIntentId);

        if (!paymentIntent) {
            throw new Error("Payment intent not found");
        }

        if (paymentIntent.status === "paid") {
            throw new Error("Payment already completed");
        }

        if (
            paymentIntent.status === "expired" ||
            isCheckoutExpired(invoice.issued_at, paymentIntent.expires_at)
        ) {
            throw new Error(
                "This payment link has expired. Create a new order."
            );
        }

        if (!invoice.public_token) {
            throw new Error("Invoice public token is missing");
        }

        // Settlement must be configured before starting or resuming checkout.
        // Merchant approval is mandatory for payment initialization.
        const paymentMerchant = await Merchant.findByPk(invoice.merchant_id);

        if (!paymentMerchant) {
            throw new Error("Merchant not found");
        }


        if (paymentMerchant.status === "suspended") {
            throw new Error("MERCHANT_SUSPENDED");
        }
        if (paymentMerchant.status !== "approved") {
            throw new Error("MERCHANT_APPROVAL_REQUIRED");
        }

        if (!String(paymentMerchant.paystack_subaccount_code || "").trim()) {
            throw new Error("Merchant settlement subaccount not configured");
        }
        let verifiedFailedReference: string | undefined;
        // Check the previous attempt before reusing or replacing checkout.
        if (paymentIntent.gateway_reference) {
            if (
                Number(invoice.merchant_id) !== Number(paymentIntent.merchant_id) ||
                Math.round(Number(paymentIntent.amount) * 100) !==
                Math.round(amountNaira * 100)
            ) {
                throw new Error("Payment ownership or amount mismatch");
            }

            // Verification errors stop checkout; never assume an unknown attempt failed.
            const [trackingRows] = await sequelize.query(
                `SELECT gateway_environment, initialization_status, lease_expires_at
                 FROM checkout_initializations
                 WHERE gateway_reference = $1
                   AND payment_intent_id = $2`,
                {
                    bind: [
                        paymentIntent.gateway_reference,
                        paymentIntent.id,
                    ],
                }
            );

            const tracking = (
                trackingRows as Array<{
                    gateway_environment: string;
                    initialization_status: string;
                    lease_expires_at: Date | string | null;
                }>
            )[0];

            if (!tracking) {
                throw new Error("CHECKOUT_RECOVERY_REQUIRED");
            }

            if (
                tracking.gateway_environment !==
                currentGatewayEnvironment
            ) {
                throw new Error("CHECKOUT_ENVIRONMENT_MISMATCH");
            }

            if (tracking.initialization_status === "initializing") {
                const leaseExpiry = tracking.lease_expires_at
                    ? new Date(tracking.lease_expires_at).getTime()
                    : NaN;

                if (!Number.isFinite(leaseExpiry) ||
                    leaseExpiry > Date.now()) {
                    throw new Error("CHECKOUT_INITIALIZATION_IN_PROGRESS");
                }

                // A stale lease permits read-only verification.
                // It does not authorize another gateway initialization.
            }

            const verified = await paystack.verifyTransaction(
                paymentIntent.gateway_reference
            ).catch((error: unknown) => {
                if (PaystackService.isTransactionNotFound(error)) {
                    throw new Error(
                        "The previous checkout was not found at the payment gateway. " +
                        "Your invoice is preserved and requires checkout recovery."
                    );
                }

                throw error;
            });

            if (
                !verified.status ||
                verified.data?.reference !== paymentIntent.gateway_reference ||
                verified.data?.currency !== "NGN" ||
                Number(verified.data?.amount) !== Math.round(amountNaira * 100)
            ) {
                throw new Error("CHECKOUT_RECOVERY_REQUIRED");
            }

            const previousStatus = String(
                verified.data.status || ""
            ).toLowerCase();

            if (previousStatus === "success") {
                const reconciliation =
                    new PaymentReconciliationService();

                const result = await reconciliation.reconcileInvoice(
                    invoice.id,
                    paymentIntent.gateway_reference
                );

                if (result.paid) {
                    throw new Error("CHECKOUT_ALREADY_PAID");
                }

                throw new Error("CHECKOUT_PAYMENT_PROCESSING");
            }

            if (["pending", "processing", "queued"].includes(previousStatus)) {
                throw new Error("CHECKOUT_PAYMENT_PROCESSING");
            }

            // An abandoned checkout is not a successful payment.
            // Reuse the existing initialized checkout without
            // creating another financial reservation or reference.
            const canResumeAbandonedCheckout =
                previousStatus === "abandoned" &&
                tracking.initialization_status === "initialized";

            if (
                previousStatus === "ongoing" ||
                canResumeAbandonedCheckout
            ) {
                if (!paymentIntent.gateway_authorization_url) {
                    throw new Error("CHECKOUT_RECOVERY_REQUIRED");
                }

                const checkoutUrl = new URL(
                    String(paymentIntent.gateway_authorization_url || "")
                );

                if (
                    checkoutUrl.protocol !== "https:" ||
                    checkoutUrl.hostname !== "checkout.paystack.com" ||
                    checkoutUrl.username ||
                    checkoutUrl.password ||
                    verified.data?.paid_at
                ) {
                    throw new Error("CHECKOUT_RECOVERY_REQUIRED");
                }
                if (!paymentIntent.gateway_authorization_url) {
                    throw new Error("CHECKOUT_RECOVERY_REQUIRED");
                }

                if ((await Merchant.findByPk(invoice.merchant_id))?.status !== 'approved') {
                    throw new Error('MERCHANT_SUSPENDED');
                }
                return {
                    reference: paymentIntent.gateway_reference,
                    authorization_url: paymentIntent.gateway_authorization_url,
                    access_code: paymentIntent.gateway_access_code || undefined,
                    resumed: true,
                };
            }

            if (!["failed", "abandoned"].includes(previousStatus)) {
                throw new Error(
                    "CHECKOUT_RECOVERY_REQUIRED"
                );
            }

            // Fail closed until every gateway attempt is tracked durably.
            // Otherwise a late success for an older reference can be lost.
            throw new Error(
                "CHECKOUT_RECOVERY_REQUIRED"
            );
        }

        if (
            Number(invoice.merchant_id) !==
            Number(paymentIntent.merchant_id)
        ) {
            throw new Error("Payment ownership mismatch");
        }

        const expectedAmountKobo =
            Math.round(Number(paymentIntent.amount) * 100);

        const invoiceAmountKobo =
            Math.round(amountNaira * 100);

        if (
            !Number.isFinite(expectedAmountKobo) ||
            expectedAmountKobo <= 0 ||
            expectedAmountKobo !== invoiceAmountKobo
        ) {
            throw new Error("Payment amount mismatch");
        }

        const merchant = await Merchant.findByPk(
            invoice.merchant_id
        );

        if (!merchant) {
            throw new Error("Merchant not found");
        }

        // Paystack requires an email even when the customer chooses a printed
        // or SMS receipt. This address is used only for gateway initialization;
        // the optional customer address remains null in PayVerify.
        const gatewayEmail =
            receiptEmail ||
            String(merchant.email || '').trim() ||
            String(process.env.PAYSTACK_FALLBACK_EMAIL || '').trim() ||
            'payments@payverify.ng';

        // The public token identifies the PayVerify invoice page. The gateway
        // reference identifies this Paystack attempt; they are deliberately
        // different so an order can safely resume without creating a new order.
        const reference =
            `PV-${invoice.id}-${crypto.randomBytes(10).toString("hex")}`;

        const frontendUrl =
            String(
                process.env.FRONTEND_URL ||
                "http://localhost:5173"
            ).replace(/\/+$/, "");

        const callbackUrl =
            `${frontendUrl}/pay/${encodeURIComponent(invoice.public_token)}`;

        // Never fall back to a live settlement subaccount in test mode.
        const configuredGatewayKey =
            String(process.env.PAYSTACK_SECRET_KEY || "").trim();

        const isTestGateway =
            configuredGatewayKey.startsWith("sk_test_");

        const isLiveGateway =
            configuredGatewayKey.startsWith("sk_live_");

        if (!isTestGateway && !isLiveGateway) {
            throw new Error("Payment gateway is not configured.");
        }

        let subaccount = "";

        if (isTestGateway) {
            const testMerchantId =
                String(process.env.PAYVERIFY_TEST_MERCHANT_ID || "").trim();

            if (
                !testMerchantId ||
                String(merchant.id) !== testMerchantId
            ) {
                throw new Error(
                    "Test settlement subaccount is not configured for this merchant."
                );
            }

            subaccount = String(
                process.env.PAYVERIFY_TEST_SUBACCOUNT_CODE || ""
            ).trim();

            if (!/^ACCT_[A-Za-z0-9]+$/.test(subaccount)) {
                throw new Error(
                    "Test settlement subaccount is invalid."
                );
            }
        } else {
            subaccount = String(
                merchant.paystack_subaccount_code || ""
            ).trim();
        }


        // PAYVERIFY_LIVE_SUBACCOUNT_GUARD
        const livePaystackMode = String(
            process.env.PAYSTACK_SECRET_KEY || ""
        ).startsWith("sk_live_");

        if (
            livePaystackMode &&
            !/^ACCT_[A-Za-z0-9]+$/.test(subaccount)
        ) {
            throw new Error(
                "Live payment requires a configured Paystack merchant subaccount"
            );
        }

        const feeBearer = String(
            merchant.paystack_fee_bearer || "subaccount"
        ).trim().toLowerCase();

        if (feeBearer !== "account" && feeBearer !== "subaccount") {
            throw new Error("Invalid Paystack fee bearer configuration");
        }

        // Atomic reservation also creates Transaction and Payment records.
        // The gateway call is deliberately outside the DB transaction.
        const gatewayEnvironment = currentGatewayEnvironment;

        const leaseOwner = crypto.randomUUID();

        const reservedCommission = await CheckoutReservationService.reserveCheckout({
            gatewayEnvironment,
            leaseOwner,
            invoiceId: invoice.id,
            paymentIntentId: paymentIntent.id,
            reference,
            customerEmail: receiptEmail,
            customerPhone: receiptPhone,
            verifiedFailedReference,
            amountNaira,
            subaccountCode: subaccount,
            feeBearer,
        });

        try {
            const response = await paystack.initializePayment({
                email: gatewayEmail,
                amountNaira,
                reference,
                callback_url: callbackUrl,
                metadata: {
                    invoiceId,
                    paymentIntentId: paymentIntent.id,
                    purchaseOrderId: paymentIntent.purchase_order_id,
                    merchantId: invoice.merchant_id,
                    source: "payverify_invoice",
                },
                ...(subaccount
                    ? {
                        subaccount,
                        transaction_charge: reservedCommission.commissionKobo,
                        bearer: feeBearer,
                    }
                    : {}),
            });

            // A webhook can confirm payment while initialization is returning.
            // Never overwrite a newer reference or a completed intent.
            await sequelize.transaction(async (dbTransaction) => {
                const lockedIntent = await PaymentIntent.findByPk(paymentIntent.id, {
                    transaction: dbTransaction,
                    lock: dbTransaction.LOCK.UPDATE,
                });
                if (!lockedIntent || lockedIntent.gateway_reference !== reference) {
                    throw new Error("Checkout reference changed during initialization");
                }
                await sequelize.query(
                    `UPDATE checkout_initializations
                     SET initialization_status = 'initialized',
                         lease_owner = NULL,
                         lease_expires_at = NULL,
                         last_error_code = NULL,
                         updated_at = NOW()
                     WHERE gateway_reference = $1
                       AND lease_owner = $2`,
                    {
                        bind: [reference, leaseOwner],
                        transaction: dbTransaction,
                    }
                );

                if (lockedIntent.status === "pending") {
                    await lockedIntent.update({
                        gateway_authorization_url: response.data.authorization_url,
                        gateway_access_code: response.data.access_code,
                    }, { transaction: dbTransaction });
                }
            });

            return {
                reference,
                authorization_url:
                    response.data.authorization_url,
                access_code:
                    response.data.access_code,
                resumed: false,
            };
        } catch (error) {
            // Never assume a failed HTTP response means no payment exists.
            // Preserve the financial snapshot and block automatic replay.
            try {
                await sequelize.query(
                    `UPDATE checkout_initializations
                     SET initialization_status = 'uncertain',
                         lease_owner = NULL,
                         lease_expires_at = NULL,
                         last_error_code = 'INITIALIZATION_UNCERTAIN',
                         updated_at = NOW()
                     WHERE gateway_reference = $1
                       AND lease_owner = $2`,
                    {
                        bind: [reference, leaseOwner],
                    }
                );
            } catch {
                console.error(
                    "Unable to record uncertain checkout state",
                    reference
                );
            }

            throw error;
        }
    }
}
