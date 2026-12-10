import { useEffect, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import api from "../services/api";
import logo from "../assets/payverify-logo.png";

type PublicVerification = {
    status: string;
    merchantName?: string;
    bankName?: string;
    accountLastFour?: string;
    verifiedAt?: string;
    reference?: string;
};

const labels: Record<string, string> = {
    verified: "Verified payment destination",
    pending: "Verification pending",
    suspended: "Merchant suspended",
    revoked: "Destination verification no longer valid",
    unavailable: "Verification unavailable",
};

function initials(name: string) {
    const words = name.replace(/([a-z])([A-Z])/g, "$1 $2").trim().split(/[^\p{L}\p{N}]+/u);
    return words.slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase() || "PV";
}

export default function MerchantVerificationPage() {
    const token = useParams().invoiceId || "";
    const location = useLocation();
    const [record, setRecord] = useState<PublicVerification | null>(null);
    useEffect(() => {
        const controller = new AbortController();
        setRecord(null);
        api.get<PublicVerification>(`/public/invoices/${encodeURIComponent(token)}/merchant-verification`, {
            signal: controller.signal,
        }).then(({ data }) => setRecord(data)).catch(() => {
            if (!controller.signal.aborted) setRecord({ status: "unavailable" });
        });
        return () => controller.abort();
    }, [token]);

    const verified = record?.status === "verified";
    return (
        <main className="min-vh-100 px-3 py-4" style={{ background: "#0b1913", color: "#e9fff2" }}>
            <section className="mx-auto rounded-4 border border-success p-3 p-sm-4" style={{ maxWidth: 600, background: "#11251a", overflowWrap: "anywhere" }}>
                <img width="132" height="auto" src={logo} alt="PayVerify" />
                <h1 className="h2 mt-3">Know who you’re paying.</h1>
                <p>Check the merchant and the payment destination associated with this invoice.</p>
                {record?.merchantName && (
                    <div className="d-flex align-items-center gap-3 mb-3">
                        <span aria-hidden="true" className="rounded-circle bg-success d-grid flex-shrink-0"
                            style={{ width: 48, height: 48, placeItems: "center" }}>{initials(record.merchantName)}</span>
                        <h2 className="h4 mb-0">{record.merchantName}</h2>
                    </div>
                )}
                <p role="status" className={verified ? "text-success-emphasis badge text-bg-success" : "badge text-bg-secondary"}>
                    {record ? labels[record.status] || labels.unavailable : "Checking verification…"}
                </p>
                {verified && <p>PayVerify confirmed the merchant’s authorization to use this settlement account and its link to the invoice’s Paystack destination.</p>}
                <dl>
                    {verified && record.bankName && <><dt>Bank</dt><dd>{record.bankName}</dd></>}
                    {verified && record.accountLastFour && <><dt>Settlement account</dt><dd>•••• {record.accountLastFour}</dd></>}
                    {verified && record.verifiedAt && <><dt>Destination confirmed</dt><dd>{new Date(record.verifiedAt).toLocaleDateString()}</dd></>}
                    {record?.reference && <><dt>Verification reference</dt><dd>{record.reference}</dd></>}
                </dl>
                <p className="small">Verification covers the checks shown here. Product delivery, merchant conduct, and refunds are outside its scope.</p>
                <Link className="btn btn-outline-light" to={token ? `/pay/${encodeURIComponent(token)}` : "/"} state={location.state?.paymentReturnState} replace>Return to payment</Link>
            </section>
        </main>
    );
}
