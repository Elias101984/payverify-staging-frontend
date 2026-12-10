import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faShieldAlt } from "@fortawesome/free-solid-svg-icons";
import { Badge, Button, Form, Spinner } from "react-bootstrap";
import { Link, useLocation, useParams } from "react-router-dom";
import { QRCodeSVG } from "qrcode.react";
import { toast } from "react-toastify";

import api from "../services/api";
import { useAuth } from "../contexts/AuthContext";
import { PaymentVerificationService } from "../services/paymentVerificationService";
import payVerifyLogo from "../assets/payverify-logo.png";

type PublicInvoicePayload = {
    invoice: {
        id: number;
        amount: number;
        status: string;
        customerEmail?: string | null;
        issuedAt?: string;
        publicToken?: string;
    };
    payment: {
        status: string;
        paidAt?: string | null;
        reference?: string | null;
        expiresAt?: string | null;
        checkoutStarted?: boolean;
        customerName?: string | null;
        customerPhone?: string | null;
        settlementStatus?: string | null;
        settlementId?: number | null;
        settlementDate?: string | null;
    };
    order: {
        id: number;
        reference: string;
        status?: string | null;
        customerName?: string | null;
        description?: string | null;
        totalAmount: number;
        items: Array<{
            id: number;
            name: string;
            description?: string | null;
            quantity: number;
            unitPrice: number;
            lineTotal: number;
        }>;
    } | null;
    merchant?: {
        name: string | null;
    };
    verifiedDestination?: { accountLastFour: string } | null;
    verification: {
        available: boolean;
        verified: boolean;
        merchantName?: string;
        bankName?: string;
        accountName?: string;
        accountNumberMasked?: string;
        trustScore?: number;
        verificationStatus?: string | null;
        verificationBadge?: string;
        message?: string;
        checkedAt?: string;
    };
};

const formatNaira = (value: number) =>
    new Intl.NumberFormat("en-NG", {
        style: "currency",
        currency: "NGN",
        maximumFractionDigits: 2,
    }).format(Number(value || 0));

export default function InvoicePayPage() {
    const params = useParams();
    const { state } = useLocation();
    const { isAuthenticated, user } = useAuth();
    const isStaff = isAuthenticated && ["merchant", "admin", "agent"].includes(user?.role || "");
    const returnTo = state?.invoiceReturnTo;
    const trustedOrigin = typeof returnTo === "string" &&
        (returnTo === "/dashboard" || /^\/purchase-orders\/[1-9]\d*$/.test(returnTo));
    const exitTo = isStaff ? (trustedOrigin ? returnTo : "/dashboard") : "/";
    const exitState = isStaff && exitTo === "/dashboard" ? { openOrders: true } : undefined;
    const invoiceHeader = (
        <header className="pv-public-header">
            <Link to={exitTo} state={exitState} replace className="pv-invoice-exit" aria-label="Back">
                <span aria-hidden="true">←</span> <span className="pv-invoice-exit-label">Back</span>
            </Link>
            <img className="pv-public-logo" src={payVerifyLogo} alt="PayVerify" />
            <span className="pv-invoice-provider">Secure payment via Paystack</span>
        </header>
    );
    const invoiceToken = String(params.invoiceId || "").trim();
    const verificationPath = `/pay/${encodeURIComponent(invoiceToken)}/verify`;
    const verificationUrl = new URL(verificationPath, window.location.origin).href;

    const checkoutRef = useRef<HTMLElement>(null);

    const [payload, setPayload] =
        useState<PublicInvoicePayload | null>(null);
    const [email, setEmail] = useState("");
    const [phone, setPhone] = useState("");
    const [loading, setLoading] = useState(true);
    const [startingPayment, setStartingPayment] = useState(false);
    const [error, setError] = useState("");

    useEffect(() => {
        const viewport = window.visualViewport;
        const checkout = checkoutRef.current;
        if (!viewport || !checkout) return;

        const resize = () => {
            if (viewport.scale === 1) {
                checkout.style.setProperty('--pv-checkout-height', `${Math.floor(viewport.height)}px`);
            }
        };
        resize();
        viewport.addEventListener('resize', resize);
        return () => viewport.removeEventListener('resize', resize);
    }, [loading, payload, error]);

    const loadInvoice = useCallback(
        async (silent = false) => {
            if (!invoiceToken) {
                setError("This payment link is invalid.");
                setLoading(false);
                return;
            }

            try {
                if (!silent) setLoading(true);

                const response = await api.get<PublicInvoicePayload>(
                    `/public/invoices/${encodeURIComponent(invoiceToken)}`,
                    { timeout: 65000 }
                );

                setPayload(response.data);
                setError("");

                if (response.data.invoice.customerEmail) {
                    setEmail((current) =>
                        current || response.data.invoice.customerEmail || ""
                    );
                }
                if (response.data.payment.customerPhone) {
                    setPhone((current) =>
                        current || response.data.payment.customerPhone || ""
                    );
                }
            } catch (requestError: any) {
                if (!silent) {
                    setError(
                        requestError?.response?.data?.message ||
                        "Unable to load this invoice."
                    );
                }
            } finally {
                if (!silent) setLoading(false);
            }
        },
        [invoiceToken]
    );

    useEffect(() => {
        loadInvoice();
    }, [loadInvoice]);

    const invoiceStatus = String(
        payload?.invoice.status || ""
    ).toLowerCase();
    const paymentStatus = String(
        payload?.payment.status || ""
    ).toLowerCase();

    const orderStatus = String(
        payload?.order?.status || ""
    ).toLowerCase();

    // A cancelled order invalidates the old invoice/payment package.  It must
    // never render a Pay/Resume button, even if a stale browser tab still has
    // the public link open.
    const isCancelled =
        invoiceStatus === "cancelled" ||
        paymentStatus === "cancelled" ||
        orderStatus === "cancelled";

    const isPaid =
        !isCancelled &&
        (invoiceStatus === "paid" || paymentStatus === "paid");

    const isExpired = useMemo(() => {
        const expiresAt = payload?.payment.expiresAt;
        return Boolean(
            expiresAt && new Date(expiresAt).getTime() < Date.now()
        );
    }, [payload?.payment.expiresAt]);

    const shouldConfirm =
        !isPaid &&
        !isCancelled &&
        (invoiceStatus === "processing" ||
            new URLSearchParams(window.location.search).has("reference") ||
            new URLSearchParams(window.location.search).has("trxref"));

    // Webhooks update the database. Check that state only a few times after
    // checkout; never initiate Paystack verification from a status GET.
    useEffect(() => {
        if (!shouldConfirm) return;

        let attempts = 0;
        let requestInFlight = false;
        let confirmationHandled = false;
        let active = true;

        const timer = window.setInterval(async () => {
            if (!active || requestInFlight || confirmationHandled || document.visibilityState !== "visible") return;

            requestInFlight = true;
            attempts += 1;

            try {
                const response = await api.get<{
                    invoiceStatus: string;
                    paymentStatus: string;
                    paidAt?: string | null;
                }>(
                    `/public/invoices/${encodeURIComponent(invoiceToken)}/status`
                );

                const confirmedPaid =
                    String(response.data.invoiceStatus).toLowerCase() === "paid" ||
                    String(response.data.paymentStatus).toLowerCase() === "paid";

                // Preserve the confirmed payment status immediately, even if
                // the subsequent full receipt refresh cannot be completed.
                setPayload((current) =>
                    current
                        ? {
                            ...current,
                            invoice: {
                                ...current.invoice,
                                status: response.data.invoiceStatus,
                            },
                            payment: {
                                ...current.payment,
                                status: response.data.paymentStatus,
                                paidAt: response.data.paidAt || current.payment.paidAt,
                            },
                        }
                        : current
                );

                if (confirmedPaid && active && !confirmationHandled) {
                    confirmationHandled = true;
                    window.clearInterval(timer);

                    // Refresh complete receipt details once payment is confirmed.
                    await loadInvoice(true);
                }
            } catch (pollError) {
                if (active) {
                    console.error("Payment status poll failed:", pollError);
                }
            } finally {
                requestInFlight = false;
            }

            if (attempts >= 6) {
                window.clearInterval(timer);
            }
        }, 10000);

        return () => {
            active = false;
            window.clearInterval(timer);
        };
    }, [invoiceToken, shouldConfirm, loadInvoice]);

    const downloadReceipt = async () => {
        try {
            const response = await api.get(
                `/public/invoices/${encodeURIComponent(invoiceToken)}/receipt`,
                { responseType: "blob" }
            );

            const blob = new Blob([response.data], {
                type: "application/pdf",
            });

            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");

            link.href = url;
            link.download = `PV-RCP-${payload?.invoice.id}.pdf`;

            document.body.appendChild(link);
            link.click();
            link.remove();

            window.setTimeout(() => URL.revokeObjectURL(url), 30000);

        } catch {
            toast.error("Unable to download receipt. Please try again.");
        }
    };

    const shareReceipt = async () => {
        const url = new URL(window.location.pathname, window.location.origin).href;

        try {
            if (navigator.share) {
                await navigator.share({
                    title: "PayVerify Payment Receipt",
                    text: "View your verified payment receipt.",
                    url,
                });
            } else {
                await navigator.clipboard.writeText(url);
                toast.success("Receipt link copied.");
            }
        } catch (error) {
            if (!(error instanceof Error) || error.name !== "AbortError") {
                toast.error("Unable to share receipt.");
            }
        }
    };

    const handlePay = async () => {
        if (!payload?.invoice.id) return;

        if (isCancelled) {
            toast.error(
                "This order was cancelled. Ask the merchant to create a new order."
            );
            return;
        }

        if (!payload.verification.available || !payload.verification.verified) {
            toast.error(
                payload.verification.message ||
                "Merchant registration could not be confirmed."
            );
            return;
        }

        if (email.trim() && !/^\S+@\S+\.\S+$/.test(email.trim())) {
            toast.error("Enter a valid email address or leave it blank.");
            return;
        }

        try {
            setStartingPayment(true);

            const result =
                await PaymentVerificationService.continuePayment({
                    invoiceId: payload.invoice.id,
                    invoiceToken,
                    email: email.trim() || undefined,
                    phone: phone.trim() || undefined,
                });

            if (!result.authorization_url) {
                throw new Error("Paystack checkout URL was not returned.");
            }

            window.location.assign(result.authorization_url);
        } catch (paymentError: any) {
            toast.error(
                paymentError?.response?.data?.message ||
                paymentError?.message ||
                "Unable to start payment."
            );
            setStartingPayment(false);
        }
    };

    if (loading) {
        return (
            <main className="pv-public-invoice">
                {invoiceHeader}
                <div className="pv-invoice-loading" role="status">
                    <Spinner animation="border" variant="success" />
                    <p>Loading invoice…</p>
                </div>
                <Styles />
            </main>
        );
    }

    if (error || !payload) {
        return (
            <main className="pv-public-invoice">
                {invoiceHeader}
                <section className="pv-invoice-card pv-message-card">
                    <h2>Invoice unavailable</h2>
                    <p>{error || "This invoice could not be loaded."}</p>
                </section>
                <Styles />
            </main>
        );
    }

    if (isCancelled) {
        return (
            <main className="pv-public-invoice">
                {invoiceHeader}
                <section className="pv-invoice-card pv-message-card pv-cancelled-card">
                    <div className="pv-cancelled-icon">×</div>
                    <h1>Payment request cancelled</h1>
                    <p>
                        This order was cancelled by the merchant. Its payment link
                        and QR session are closed.
                    </p>
                    <div className="pv-cancelled-note">
                        Ask the merchant to create a new order if payment is still required.
                    </div>
                    <p className="pv-receipt-footer">
                        Order {payload.order?.reference || `#${payload.invoice.id}`} · Powered by PayVerify
                    </p>
                </section>
                <Styles />
            </main>
        );
    }

    if (isPaid) {
        return (
            <main className="pv-public-invoice pv-center">
                <section className="pv-invoice-card pv-confirmation">
                    <div className="pv-success-icon">✓</div>
                    <div className="pv-receipt-brand">
                        <img src={payVerifyLogo} alt="PayVerify" />
                        <span>Verified payment receipt</span>
                    </div>
                    <h1>Payment confirmed</h1>
                    <p>
                        Your payment to {payload.merchant?.name || payload.verification.merchantName || "the merchant"} has been verified.
                    </p>
                    <div className="pv-receipt-number">Receipt PV-RCP-{payload.invoice.id}</div>
                    <div className="pv-confirm-grid">
                        <div><span>Merchant</span><strong>{payload.merchant?.name || payload.verification.merchantName || "Merchant"}</strong></div>
                        <div><span>Order</span><strong>{payload.order?.reference || `#${payload.invoice.id}`}</strong></div>
                        <div><span>Customer</span><strong>{payload.order?.customerName || payload.payment.customerName || "Walk-in customer"}</strong></div>
                        <div><span>Amount</span><strong>{formatNaira(payload.invoice.amount)}</strong></div>
                        <div><span>Payment</span><strong>PAID</strong></div>
                        <div><span>Paid on</span><strong>{payload.payment.paidAt ? new Date(payload.payment.paidAt).toLocaleString("en-NG") : "Confirmed"}</strong></div>
                        {payload.payment.reference && (
                            <div><span>Payment reference</span><strong className="pv-reference">{payload.payment.reference}</strong></div>
                        )}

                    </div>
                    {Boolean(payload.order?.items?.length) && (
                        <div className="pv-order-summary pv-receipt-items">
                            <h2>Purchase details</h2>
                            {payload.order?.items.map(item => (
                                <div className="pv-line-item" key={item.id}>
                                    <div>
                                        <strong>{item.name}</strong>
                                        <small>Qty: {item.quantity}</small>
                                    </div>
                                    <span>{formatNaira(item.lineTotal)}</span>
                                </div>
                            ))}
                        </div>
                    )}

                    <div className="pv-receipt-actions pv-download-actions">
                        <Button variant="success" onClick={downloadReceipt}>
                            Download receipt
                        </Button>

                        <Button variant="outline-light" onClick={() => window.print()}>
                            Print
                        </Button>

                        <Button variant="outline-light" onClick={shareReceipt}>
                            Share
                        </Button>
                    </div>
                    <div className="pv-receipt-actions">
                        <a href="/dashboard" className="pv-return-button">
                            Return to PayVerify
                        </a>
                    </div>
                    <p className="pv-receipt-footer">Powered by PayVerify • Secure merchant verification and payment</p>
                </section>
                <Styles />
            </main>
        );
    }

    return (
        <main className="pv-public-invoice pv-checkout" ref={checkoutRef}>
            {invoiceHeader}

            <section className="pv-invoice-card">
                <div className="pv-checkout-review">
                    <div className="pv-invoice-heading">
                        <div>
                            <span className="pv-eyebrow">Invoice</span>
                            <h1>{payload.order?.reference || `#${payload.invoice.id}`}</h1>
                        </div>
                        <Badge bg={shouldConfirm ? "info" : "warning"}>
                            {shouldConfirm ? "Payment pending" : "Awaiting payment"}
                        </Badge>
                    </div>

                    <div className={
                        payload.verifiedDestination
                            ? "pv-verification pv-verified pv-verification-with-qr"
                            : "pv-verification pv-unverified"
                    }>
                        <div>
                            <strong>{payload.verifiedDestination
                                ? "Verified payment destination"
                                : payload.verification.verified
                                    ? "Merchant registered with PayVerify"
                                    : "Merchant registration not confirmed"}</strong>
                            <p>{payload.merchant?.name || payload.verification.merchantName || "Merchant"}</p>
                            {payload.verifiedDestination ? (
                                <div className="pv-destination">
                                    <span className="pv-destination-shield" aria-hidden="true">
                                        <FontAwesomeIcon icon={faShieldAlt} />
                                    </span>
                                    <div className="pv-destination-copy">
                                        <span>Settlement account <strong aria-label={`Ending in ${payload.verifiedDestination.accountLastFour}`}>
                                        •••• {payload.verifiedDestination.accountLastFour}
                                        </strong></span>
                                        <Link className="pv-verification-link" to={verificationPath} state={{ paymentReturnState: state }}>Verify merchant details →</Link>
                                        <small className="d-block">Scan to verify the merchant.</small>
                                    </div>
                                </div>
                            ) : <small>Settlement account verification is unavailable for this invoice.</small>}
                        </div>
                        {payload.verifiedDestination && (
                            <Link className="pv-verification-qr" to={verificationPath} state={{ paymentReturnState: state }} aria-label="Verify merchant details using the QR code">
                                <QRCodeSVG value={verificationUrl} size={100} marginSize={4} level="M" aria-hidden="true" />
                            </Link>
                        )}
                    </div>

                    <div className="pv-order-summary">
                        <h2>Invoice summary</h2>
                        <div className="pv-customer-summary">
                            <span>Customer</span>
                            <strong>{payload.order?.customerName || payload.payment.customerName || "Walk-in customer"}</strong>
                        </div>
                        <div className="pv-checkout-items" role="region" aria-label="Invoice line items" tabIndex={0}>
                            {payload.order?.items?.length ? (
                                payload.order.items.map((item) => (
                                    <div className="pv-line-item" key={item.id}>
                                        <div>
                                            <strong>{item.name}</strong>
                                            <small>{item.quantity} × {formatNaira(item.unitPrice)}</small>
                                        </div>
                                        <span>{formatNaira(item.lineTotal)}</span>
                                    </div>
                                ))
                            ) : (
                                <div className="pv-line-item">
                                    <div><strong>{payload.order?.description || "Order payment"}</strong></div>
                                    <span>{formatNaira(payload.invoice.amount)}</span>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
                <footer className="pv-checkout-footer">
                    {!payload.verification.verified && (
                        <div className="pv-payment-paused" role="alert">
                            {payload.verification.message ||
                                "Payment is paused until PayVerify can confirm merchant registration."}
                        </div>
                    )}

                    <div className="pv-receipt-fields">
                        <Form.Group controlId="receipt-email">
                            <Form.Label>Receipt email (optional)</Form.Label>
                            <Form.Control
                                type="email"
                                value={email}
                                placeholder="customer@example.com"
                                onChange={(event) => setEmail(event.target.value)}
                                disabled={startingPayment}
                            />
                        </Form.Group>

                        <Form.Group controlId="receipt-phone">
                            <Form.Label>Receipt phone (optional)</Form.Label>
                            <Form.Control
                                type="tel"
                                value={phone}
                                placeholder="+2348012345678"
                                onChange={(event) => setPhone(event.target.value)}
                                disabled={startingPayment}
                            />
                        </Form.Group>
                    </div>

                    <div className="pv-total-row">
                        <span>Total</span>
                        <strong>{formatNaira(payload.invoice.amount)}</strong>
                    </div>

                    <Button
                        className="w-100 pv-pay-button"
                        size="lg"
                        variant="success"
                        onClick={handlePay}
                        disabled={
                            startingPayment ||
                            isCancelled ||
                            isExpired ||
                            !payload.verification.available ||
                            !payload.verification.verified
                        }
                    >
                        {startingPayment
                            ? "Opening secure checkout…"
                            : payload.payment.checkoutStarted
                                ? "Resume secure payment"
                                : `Pay ${formatNaira(payload.invoice.amount)} securely`}
                    </Button>

                    {isExpired && (
                        <p className="pv-expired">This payment request has expired.</p>
                    )}
                </footer>
            </section>
            <Styles />
        </main>
    );
}

const Styles = () => (
    <style>{`
        .pv-public-invoice {
            min-height: 100vh;
            padding: 28px 18px 54px;
            color: #eef7f2;
            background:
                radial-gradient(900px 460px at 50% -20%, rgba(31, 176, 99, .22), transparent 65%),
                linear-gradient(180deg, #07110c 0%, #0a1710 100%);
        }
        .pv-center { display: grid; place-content: center; justify-items: center; gap: 14px; }
        .pv-public-header { width: min(660px, 100%); margin: 0 auto 18px; display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); align-items: center; color: #a9bdb1; }
        .pv-public-logo { width:142px; height:auto; }
        .pv-invoice-exit {
            display: inline-flex;
            justify-self: start;
            align-items: center;
            gap: 6px;
            min-width: 44px;
            min-height: 44px;
            padding: 0 12px;
            border: 1px solid #608275;
            border-radius: 10px;
            color: #f2fff6;
            background: #152a21;
            text-decoration: none;
            font-weight: 650;
        }
        .pv-invoice-exit:hover { background: #244636; color: #fff; }
        .pv-invoice-exit:focus-visible { outline: 2px solid #a5f4cb; outline-offset: 3px; }
        .pv-invoice-loading { text-align: center; }
        .pv-invoice-provider { justify-self: end; text-align: right; }
        .pv-checkout-footer { margin-top: 16px; }
        .pv-receipt-fields { display: grid; gap: 12px; }
        .pv-checkout-items:focus-visible { outline: 2px solid #a5f4cb; outline-offset: -2px; }
        .pv-receipt-fields .form-label { color: #c9ddd1; }
        .pv-invoice-card { width: min(660px, 100%); margin: 0 auto; padding: 26px; border: 1px solid rgba(255,255,255,.12); border-radius: 20px; background: rgba(15, 31, 22, .92); box-shadow: 0 24px 70px rgba(0,0,0,.36); }
        .pv-message-card { text-align: center; }
        .pv-cancelled-card h1 { margin: 8px 0; }
        .pv-cancelled-icon { width: 70px; height: 70px; display:grid; place-items:center; margin:0 auto 14px; border-radius:50%; background:rgba(218,75,75,.16); border:1px solid rgba(255,151,151,.34); color:#ff9d9d; font-size:2.5rem; line-height:1; }
        .pv-cancelled-note { margin-top:18px; padding:12px 14px; border-radius:11px; background:rgba(218,75,75,.11); color:#ffc5c5; }
        .pv-invoice-heading { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
        .pv-invoice-heading h1 { margin: 2px 0 0; font-size: 1.45rem; }
        .pv-eyebrow { color: #91a79a; font-size: .78rem; text-transform: uppercase; letter-spacing: .08em; }
        .pv-verification { display: flex; gap: 13px; margin: 20px 0; padding: 16px; border-radius: 14px; }
        .pv-verified { background: rgba(39, 190, 105, .13); border: 1px solid rgba(85, 220, 143, .28); color: #baf4d2; }
        .pv-unverified { background: rgba(239, 169, 55, .12); border: 1px solid rgba(239, 169, 55, .28); color: #ffe0a8; }
        .pv-destination { display:flex; flex-wrap:wrap; align-items:center; gap:16px; margin-top:14px; }
        .pv-destination-shield { display:grid; place-items:center; flex:0 0 56px; height:56px; border-radius:16px; font-size:1.75rem; color:#d0ffe2; border:1px solid #6af1a9a6; background:#165b3d; box-shadow:0 0 18px 3px #58f59c85, inset 0 0 12px #58f59c33; animation:pv-destination-glow 1.8s ease-in-out 3; }
        .pv-destination-copy { flex:1 1 180px; min-width:0; }
        .pv-verification .pv-destination-copy p { opacity:1; color:#b6e4ca; font-size:.92rem; line-height:1.45; }
        .pv-destination strong { margin-inline-start:4px; font-variant-numeric:tabular-nums; white-space:nowrap; }
        @keyframes pv-destination-glow { 50% { box-shadow:0 0 27px 5px #58f59caa, inset 0 0 12px #58f59c55; } }
        @media (prefers-reduced-motion: reduce) { .pv-destination-shield { animation:none; } }
        .pv-verification-with-qr { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; }
        .pv-verification-with-qr > div { min-width: 0; }
        .pv-verification-link { color: #a5f4cb; display: inline-block; }
        .pv-verification-link:hover { color: #e2fff0; }
        .pv-verification-qr { flex: 0 0 auto; display: block; background: white; border-radius: 4px; overflow: hidden; }
        .pv-verification-qr svg { display: block; }
        @media (max-width: 560px) {
            .pv-checkout .pv-verification-with-qr { gap: 6px; line-height: 1.25; }
            .pv-checkout .pv-verification-with-qr .pv-destination { align-items: start; gap: 4px; }
            .pv-checkout .pv-verification-with-qr .pv-destination-shield { flex-basis: 22px; height: 22px; font-size: .75rem; }
            .pv-checkout .pv-verification-with-qr .pv-destination-copy { flex-basis: 0; }
            .pv-verification-link { margin-top: 3px; }
            .pv-verification-qr svg { width: 92px; height: 92px; }
        }
        .pv-verification p, .pv-verification small { margin: 4px 0 0; color: inherit; opacity: .85; }
        .pv-order-summary { margin-top: 22px; }
        .pv-order-summary h2 { font-size: 1rem; color: #a9bdb1; margin-bottom: 10px; }
        .pv-customer-summary { display:flex; justify-content:space-between; gap:16px; padding:10px 0 12px; color:#91a79a; font-size:.86rem; border-bottom:1px solid rgba(255,255,255,.09); }
        .pv-customer-summary strong { color:#dcece3; text-align:right; overflow-wrap:anywhere; }
        .pv-line-item, .pv-total-row { display: flex; justify-content: space-between; gap: 18px; padding: 13px 0; border-bottom: 1px solid rgba(255,255,255,.09); }
        .pv-line-item small { display: block; color: #91a79a; margin-top: 3px; }
        .pv-total-row { border-bottom: 0; font-size: 1.2rem; padding-top: 17px; }
        .pv-total-row strong { color: #67dc9c; }
        .pv-payment-paused { margin-top: 16px; padding: 12px; border-radius: 10px; background: rgba(218, 75, 75, .12); color: #ffc5c5; }
        .pv-pay-button { min-height: 50px; font-weight: 700; }
        .pv-expired { margin: 12px 0 0; color: #ffb8b8; text-align: center; }
        .pv-confirmation { text-align: center; }
        .pv-receipt-brand { display:flex; flex-direction:column; align-items:center; justify-content:center; gap:8px; margin-bottom:14px; text-align:center; }
        .pv-receipt-brand img { width:166px; height:auto; }
        .pv-receipt-brand span { display:block; }
        .pv-receipt-brand span { font-size:.74rem; color:#91a79a; text-transform:uppercase; letter-spacing:.08em; }
        .pv-receipt-number { display:inline-block; margin:8px 0 14px; padding:7px 12px; border:1px solid rgba(103,220,156,.28); border-radius:999px; color:#9de6bc; background:rgba(39,190,105,.09); font-size:.78rem; }
        .pv-reference { overflow-wrap:anywhere; font-size:.78rem; }
        .pv-receipt-actions {
            display: flex;
            justify-content: center;
            margin-top: 16px;
        }
        .pv-return-button {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            min-height: 44px;
            padding: 11px 18px;
            border-radius: 10px;
            background: #1d6146;
            color: #ffffff;
            font-weight: 700;
            text-decoration: none;
        }
        .pv-return-button:hover {
            background: #247a56;
            color: #ffffff;
        }
        .pv-receipt-footer { margin:18px 0 0 !important; font-size:.72rem; color:#789080 !important; }
        .pv-success-icon { width: 70px; height: 70px; display: grid; place-items: center; margin: 0 auto 16px; border-radius: 50%; background: rgba(46, 204, 113, .16); color: #67dc9c; font-size: 2rem; }
        .pv-confirmation h1 { margin: 10px 0 8px; }
        .pv-confirmation > p { color: #a9bdb1; }
        .pv-confirm-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 22px; text-align: left; }
        .pv-confirm-grid div { padding: 13px; border-radius: 11px; background: rgba(255,255,255,.05); }
        .pv-confirm-grid span { display: block; color: #91a79a; font-size: .78rem; margin-bottom: 3px; }
        @media (max-width: 560px) {
            .pv-public-invoice { padding: 18px 12px 40px; }
            .pv-invoice-card { padding: 19px; border-radius: 16px; }
            .pv-public-header { font-size: .82rem; }
            .pv-confirm-grid { grid-template-columns: 1fr; }
        }

	        .pv-public-invoice,
        .pv-public-invoice * {
            box-sizing: border-box;
        }

        .pv-public-invoice {
            width: 100%;
            min-width: 0;
        }

        .pv-public-header,
        .pv-invoice-card {
            min-width: 0;
            max-width: 100%;
        }

        .pv-public-header { gap: 8px; }

        .pv-public-logo {
            max-width: 100%;
        }

        .pv-invoice-heading > div,
        .pv-verification > div:last-child,
        .pv-line-item > div,
        .pv-confirm-grid > div {
            min-width: 0;
        }

        .pv-invoice-heading h1,
        .pv-verification strong,
        .pv-verification p,
        .pv-verification small,
        .pv-line-item strong,
        .pv-line-item small,
        .pv-confirm-grid strong,
        .pv-confirm-grid small,
        .pv-receipt-footer {
            overflow-wrap: anywhere;
        }

        .pv-invoice-heading .badge {
            flex-shrink: 0;
            white-space: normal;
            line-height: 1.4;
        }

        .pv-confirm-grid {
            grid-template-columns: repeat(2, minmax(0, 1fr));
        }

        .pv-public-invoice .form-control {
            width: 100%;
            min-width: 0;
            max-width: 100%;
            font-size: 16px;
        }

        .pv-pay-button {
            white-space: normal;
            overflow-wrap: anywhere;
        }

        @media (max-width: 560px) {
            .pv-invoice-heading {
                flex-direction: column;
                gap: 10px;
            }

            .pv-invoice-heading h1 {
                font-size: clamp(1.1rem, 5vw, 1.45rem);
            }

            .pv-verification {
                padding: 12px;
                gap: 10px;
            }

            .pv-line-item {
                flex-wrap: wrap;
                gap: 6px 12px;
            }

            .pv-line-item > div {
                flex: 1 1 160px;
            }

            .pv-line-item > span {
                max-width: 100%;
                margin-left: auto;
                overflow-wrap: anywhere;
                text-align: right;
            }

            .pv-total-row {
                flex-wrap: wrap;
                gap: 8px;
            }

            .pv-total-row strong {
                max-width: 100%;
                margin-left: auto;
                overflow-wrap: anywhere;
            }

            .pv-confirm-grid {
                grid-template-columns: minmax(0, 1fr);
            }

            .pv-pay-button {
                font-size: 1rem;
                padding: 12px;
            }
        }
        @media (max-width: 560px) {
            .pv-public-header {
                padding: 0;
                margin-bottom: 8px;
                row-gap: 3px;
            }

            .pv-public-logo { width: 120px; }
            .pv-invoice-provider {
                grid-column: 1 / -1;
                justify-self: center;
                text-align: center;
            }
            .pv-invoice-exit {
                width: 44px;
                justify-content: center;
                padding: 0;
                font-size: 1.25rem;
            }
            .pv-invoice-exit-label { display: none; }

            .pv-checkout {
                display: flex;
                flex-direction: column;
                min-height: 0;
                height: 100vh;
                height: var(--pv-checkout-height, 100dvh);
                padding: max(8px, env(safe-area-inset-top)) max(8px, env(safe-area-inset-right))
                    0 max(8px, env(safe-area-inset-left));
            }
            .pv-checkout .pv-invoice-card {
                display: flex;
                flex: 1;
                flex-direction: column;
                min-height: 0;
                padding: 10px 11px 0;
                border-radius: 14px 14px 0 0;
            }

            .pv-checkout-review {
                display: flex;
                flex: 1;
                flex-direction: column;
                gap: 6px;
                min-height: 0;
                overflow-y: auto;
            }
            .pv-checkout-review > :not(.pv-order-summary) { flex: none; }
            .pv-checkout .pv-invoice-heading { gap: 4px; }
            .pv-checkout .pv-invoice-heading h1 { font-size: 1rem; }
            .pv-checkout .pv-verification { margin: 0; padding: 8px 10px; font-size: .875rem; }
            .pv-checkout .pv-destination { margin-top: 5px; gap: 8px; flex-wrap: nowrap; }
            .pv-checkout .pv-destination-shield { flex-basis: 32px; height: 32px; font-size: 1rem; border-radius: 9px; }
            .pv-checkout .pv-destination-copy p { font-size: .75rem; line-height: 1.3; margin-top: 2px; }
            .pv-checkout .pv-order-summary {
                display: flex;
                flex: 1 1 auto;
                flex-direction: column;
                min-height: 96px;
                margin: 0;
            }
            .pv-checkout .pv-order-summary h2 { margin-bottom: 3px; font-size: .875rem; }
            .pv-checkout .pv-customer-summary { padding: 3px 0 5px; }
            .pv-checkout-items {
                flex: 1 1 auto;
                min-height: 0;
                overflow-y: auto;
            }
            .pv-checkout .pv-line-item { padding: 5px 4px 5px 0; font-size: .875rem; line-height: 1.25; }
            .pv-checkout .pv-line-item > div { flex-basis: 0; }
            .pv-checkout .pv-line-item small { margin-top: 1px; }

            .pv-checkout-footer {
                position: sticky;
                bottom: 0;
                z-index: 1;
                flex: none;
                margin-top: 0;
                padding: 7px 0 max(8px, env(safe-area-inset-bottom));
                border-top: 1px solid #32483d;
                background: #101f17;
            }
            .pv-receipt-fields { grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr); gap: 8px; }
            .pv-receipt-fields .form-label { margin-bottom: 3px; font-size: .75rem; }
            .pv-receipt-fields .form-control { min-height: 40px; padding: 5px 7px; }
            .pv-checkout .pv-total-row { padding: 6px 0; font-size: 1rem; line-height: 1.25; }
            .pv-checkout .pv-pay-button { min-height: 44px; padding: 7px 10px; }
            .pv-checkout .pv-payment-paused, .pv-checkout .pv-expired {
                margin: 0 0 4px; padding: 4px 0; font-size: .75rem;
            }
        }
        .pv-download-actions {
            flex-wrap: wrap;
            gap: 8px;
            margin-top: 22px;
        }

        .pv-receipt-items {
            text-align: left;
        }

        @media print {
            @page { size:auto; margin:12mm; }
            body { background:#fff !important; }
            .pv-public-invoice { min-height:auto; padding:0; color:#132238; background:#fff !important; }
            .pv-invoice-card { width:100%; max-width:720px; padding:24px; border:1px solid #dce5ef; color:#132238; background:#fff !important; box-shadow:none; }
            .pv-receipt-brand strong { color:#132238; }
            .pv-confirmation > p, .pv-receipt-brand span, .pv-confirm-grid span { color:#5f7083 !important; }
            .pv-customer-summary { color:#5f7083; border-color:#e3eaf2; }
            .pv-customer-summary strong { color:#132238; }
            .pv-confirm-grid div { border:1px solid #e3eaf2; color:#132238; background:#f7f9fc !important; }
            .pv-success-icon { color:#148457; border:1px solid #b9e8d2; background:#eefaf4 !important; }
            .pv-print-button { display:none !important; }
            .pv-receipt-actions { display:none !important; }
            .pv-receipt-number { color:#148457; border-color:#b9e8d2; background:#eefaf4 !important; }
        }
    `}</style>
);
