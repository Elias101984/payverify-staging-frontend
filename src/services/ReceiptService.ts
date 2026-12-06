import PDFDocument from "pdfkit";

export interface LightweightReceiptData {
    receiptNumber: string;
    merchantName: string;
    orderReference: string;
    paymentReference: string;
    paidAt: Date;
    amount: number;
    items: Array<{
        name: string;
        quantity: number;
        lineTotal: number;
    }>;
}

export class ReceiptService {

    async generateLightweightReceipt(
        receipt: LightweightReceiptData
    ): Promise<Buffer> {

        if (
            !Number.isFinite(receipt.amount) ||
            receipt.amount <= 0 ||
            !Number.isFinite(receipt.paidAt.getTime())
        ) {
            throw new Error("Invalid receipt data");
        }

        const money = (amount: number) =>
            `NGN ${amount.toLocaleString("en-NG", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
            })}`;

        const date = new Intl.DateTimeFormat("en-NG", {
            dateStyle: "medium",
            timeStyle: "short",
            timeZone: "Africa/Lagos",
        }).format(receipt.paidAt);

        return new Promise<Buffer>((resolve, reject) => {

            const doc = new PDFDocument({
                size: [226.77, 600],
                margin: 16,
                compress: true,
                info: {
                    Title: "PayVerify Payment Receipt",
                    Author: "PayVerify",
                },
            });

            const buffers: Buffer[] = [];

            doc.on("data", (chunk: Buffer) => {
                buffers.push(chunk);
            });

            doc.once("error", reject);

            doc.once("end", () => {
                resolve(Buffer.concat(buffers));
            });

            try {
                doc.font("Helvetica-Bold")
                    .fontSize(19)
                    .fillColor("#14532d")
                    .text("PayVerify", { align: "center" });

                doc.moveDown(0.4);

                doc.fontSize(10)
                    .text("PAYMENT RECEIPT", { align: "center" });

                doc.moveDown();

                doc.fontSize(12)
                    .text("PAYMENT SUCCESSFUL", { align: "center" });

                doc.moveDown(0.5);

                doc.fontSize(20)
                    .text(money(receipt.amount), { align: "center" });

                doc.moveDown();

                const field = (label: string, value: string) => {
                    doc.font("Helvetica")
                        .fontSize(8)
                        .fillColor("#64748b")
                        .text(label);

                    doc.font("Helvetica-Bold")
                        .fontSize(10)
                        .fillColor("#111827")
                        .text(value);

                    doc.moveDown(0.5);
                };

                field("Receipt", receipt.receiptNumber);
                field("Merchant", receipt.merchantName);
                field("Order", receipt.orderReference);
                field("Paid on (WAT)", date);
                field("Payment reference", receipt.paymentReference);

                if (receipt.items.length > 0) {

                    doc.moveDown(0.5);

                    doc.font("Helvetica-Bold")
                        .fontSize(10)
                        .text("PURCHASE DETAILS");

                    doc.moveDown(0.4);

                    for (const item of receipt.items) {
                        doc.font("Helvetica")
                            .fontSize(9)
                            .text(`${item.quantity} x ${item.name}`);

                        doc.text(money(item.lineTotal), {
                            align: "right",
                        });

                        doc.moveDown(0.4);
                    }
                }

                doc.moveDown();

                doc.font("Helvetica-Bold")
                    .fontSize(11)
                    .fillColor("#14532d")
                    .text(`TOTAL PAID: ${money(receipt.amount)}`);

                doc.moveDown();

                doc.font("Helvetica")
                    .fontSize(8)
                    .fillColor("#64748b")
                    .text("Payment verified by PayVerify.", {
                        align: "center",
                    });

                doc.text("Thank you for your purchase.", {
                    align: "center",
                });

                doc.end();

            } catch (error) {
                reject(error);
                doc.destroy();
            }
        });
    }


    generateReceipt(
        invoice: any
    ): Buffer {

        const doc =
            new PDFDocument();

        const buffers: Buffer[] =
            [];

        doc.on(
            "data",
            buffers.push.bind(buffers)
        );

        doc.text(
            "PayVerify Receipt"
        );

        doc.text(
            `Invoice ID: ${invoice.id}`
        );

        doc.text(
            `Amount: ${invoice.amount}`
        );

        doc.end();

        return Buffer.concat(buffers);

    }

}
