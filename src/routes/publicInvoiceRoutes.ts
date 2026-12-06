import { Invoice } from "../models/Invoice";
import { Merchant } from "../models/Merchant";
import { PaymentIntent } from "../models/PaymentIntent";
import PurchaseOrder from "../models/PurchaseOrder";
import { PurchaseOrderItem } from "../models/PurchaseOrderItem";
import { ReceiptService } from "../services/ReceiptService";

// publicInvoiceRoutes.ts

import { Router } from "express";
import { PublicInvoiceController } from "../controllers/PublicInvoiceController";

const router = Router();
const controller = new PublicInvoiceController();

// 🔥 THIS MUST MATCH FRONTEND
/*router.get("/public/invoices/:token", controller.getPublicInvoice.bind(controller));*/

//router.get("/invoices/:token", controller.getPublicInvoice.bind(controller));

router.get(
    "/public/invoices/:token/status",
    controller.getPublicInvoiceStatus.bind(controller)
);

router.get(
    "/public/invoices/:token",
    controller.getPublicInvoice.bind(controller)
);

router.get("/public/invoices/:token/receipt", async (req, res) => {

    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");

    try {
        const token = String(req.params.token || "").trim();

        if (!token || token.length > 512) {
            return res.status(404).json({
                message: "Receipt not found",
            });
        }

        const invoice = await Invoice.findOne({
            where: { public_token: token },
        });

        if (!invoice) {
            return res.status(404).json({
                message: "Receipt not found",
            });
        }

        const intent = await PaymentIntent.findByPk(
            invoice.payment_intent_id
        );

        if (
            !intent ||
            invoice.status !== "paid" ||
            intent.status !== "paid" ||
            !intent.paid_at ||
            !intent.gateway_reference ||
            Number(intent.merchant_id) !== Number(invoice.merchant_id) ||
            Math.round(Number(intent.amount) * 100) !==
                Math.round(Number(invoice.amount) * 100)
        ) {
            return res.status(409).json({
                message: "Receipt is available after payment confirmation.",
            });
        }

        const merchant = await Merchant.findByPk(
            invoice.merchant_id,
            { attributes: ["name"] }
        );

        const order = await PurchaseOrder.findByPk(
            intent.purchase_order_id
        );

        if (!merchant || !order) {
            return res.status(409).json({
                message: "Receipt details are unavailable.",
            });
        }

        const items = await PurchaseOrderItem.findAll({
            where: { purchaseOrderId: order.id },
            order: [["id", "ASC"]],
        });

        const receiptNumber = `PV-RCP-${invoice.id}`;

        const pdf = await new ReceiptService()
            .generateLightweightReceipt({
                receiptNumber,
                merchantName: merchant.name,
                orderReference: String(order.poReference),
                paymentReference: String(intent.gateway_reference),
                paidAt: new Date(intent.paid_at),
                amount: Number(invoice.amount),
                items: items.map(item => ({
                    name: item.itemName,
                    quantity: Number(item.quantity),
                    lineTotal: Number(item.lineTotal),
                })),
            });

        res.setHeader("Content-Type", "application/pdf");

        res.setHeader(
            "Content-Disposition",
            `attachment; filename="${receiptNumber}.pdf"`
        );

        return res.send(pdf);

    } catch (error) {
        console.error(
            "Receipt generation failed:",
            error instanceof Error ? error.name : "UnknownError"
        );

        return res.status(500).json({
            message: "Unable to generate receipt.",
        });
    }
});

export default router;


