import PDFDocument from "pdfkit";
import { dec, money2 } from "@/lib/decimal";

export interface PoPdfLineItem {
  lineNumber: number;
  sku: string;
  productName: string;
  hsnSacCode?: string | null;
  quantityOrdered: string;
  unit: string;
  unitPrice: string;
  taxRate: string;
  taxAmount: string;
  lineTotal: string;
}

export interface PoPdfInput {
  poNumber: string;
  revisionNumber: number;
  status: string;
  currency: string;
  createdAt: Date | string;
  expectedDeliveryDate: string;
  subtotalAmount: string;
  taxAmount: string;
  freightAmount: string;
  additionalCharges: string;
  totalAmount: string;
  deliveryTerms: string;
  paymentTerms: string;
  prNumber?: string | null;
  rfqNumber?: string | null;
  quoteNumber?: string | null;
  tenant: {
    name: string;
    gstin?: string | null;
    pan?: string | null;
  };
  supplier: {
    supplierCode: string;
    legalName: string;
    tradeName?: string | null;
    gstin?: string | null;
    email: string;
    phone?: string | null;
    addresses?: Array<Record<string, string>>;
  };
  warehouse: {
    code: string;
    name: string;
    address?: Record<string, string>;
  };
  createdByName?: string | null;
  approvedByName?: string | null;
  approvedAt?: Date | string | null;
  issuedAt?: Date | string | null;
  items: PoPdfLineItem[];
}

function fmtNum(val: string | number, decimals = 2): string {
  const num = dec(val).toNumber();
  if (!Number.isFinite(num)) return money2(val);
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(num);
}

function fmtAmt(currency: string, val: string | number): string {
  return `${currency} ${fmtNum(val, 2)}`;
}

function fmtDate(val: Date | string | null | undefined): string {
  if (!val) return "N/A";
  const d = typeof val === "string" ? new Date(val) : val;
  if (Number.isNaN(d.getTime())) return String(val);
  return d.toISOString().slice(0, 10);
}

function fmtAddress(addr: Record<string, string> | undefined | null): string {
  if (!addr || typeof addr !== "object") return "On file";
  const parts = [
    addr.line1,
    addr.line2,
    addr.street,
    addr.city,
    addr.state,
    addr.pin || addr.postalCode,
    addr.country,
  ].filter((p) => typeof p === "string" && p.trim().length > 0);
  return parts.length > 0 ? parts.join(", ") : "On file";
}

function drawTableHeader(
  doc: PDFKit.PDFDocument,
  y: number,
  left: number,
  width: number
): number {
  doc.save();
  doc.rect(left, y, width, 22).fill("#0f172a");
  doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(8);
  doc.text("#", left + 6, y + 7, { width: 22 });
  doc.text("SKU / Description", left + 30, y + 7, { width: 175 });
  doc.text("Qty / UOM", left + 208, y + 7, { width: 65, align: "right" });
  doc.text("Unit Price", left + 278, y + 7, { width: 72, align: "right" });
  doc.text("Tax", left + 355, y + 7, { width: 70, align: "right" });
  doc.text("Line Total", left + 430, y + 7, { width: width - 436, align: "right" });
  doc.restore();
  return y + 22;
}

/**
 * Generates a real, downloadable PDF Purchase Order document using pdfkit.
 */
export async function generatePurchaseOrderPdf(input: PoPdfInput): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margin: 40,
      bufferPages: true,
      info: {
        Title: `Purchase Order ${input.poNumber} (Rev ${input.revisionNumber})`,
        Author: input.tenant.name,
        Subject: `Official Purchase Order ${input.poNumber}`,
      },
    });

    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer | Uint8Array) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", (err) => reject(err));

    const left = 40;
    const pageWidth = doc.page.width - 80; // 515.28 on A4

    // Top Header Banner
    doc.save();
    doc.rect(left, 36, pageWidth, 68).fill("#f8fafc");
    doc.rect(left, 36, pageWidth, 4).fill("#1d4ed8");
    doc.restore();

    doc.fillColor("#0f172a").font("Helvetica-Bold").fontSize(15);
    doc.text(input.tenant.name, left + 12, 48, { width: 300 });

    doc.fillColor("#475569").font("Helvetica").fontSize(8.5);
    const tenantMeta: string[] = [];
    if (input.tenant.gstin) tenantMeta.push(`GSTIN: ${input.tenant.gstin}`);
    if (input.tenant.pan) tenantMeta.push(`PAN: ${input.tenant.pan}`);
    doc.text(tenantMeta.join("  |  ") || "Enterprise Procurement Organization", left + 12, 68, {
      width: 300,
    });
    doc.text(`Currency: ${input.currency}`, left + 12, 81, { width: 300 });

    // Right side PO badge
    doc.fillColor("#1d4ed8").font("Helvetica-Bold").fontSize(16);
    doc.text("PURCHASE ORDER", left + 310, 46, { width: pageWidth - 322, align: "right" });
    doc.fillColor("#0f172a").font("Helvetica-Bold").fontSize(10.5);
    doc.text(`${input.poNumber}  (Rev #${input.revisionNumber})`, left + 310, 67, {
      width: pageWidth - 322,
      align: "right",
    });
    doc.fillColor("#475569").font("Helvetica").fontSize(8.5);
    doc.text(`Status: ${input.status.replace(/_/g, " ")}`, left + 310, 83, {
      width: pageWidth - 322,
      align: "right",
    });

    // Metadata Bar
    let y = 114;
    doc.save();
    doc.rect(left, y, pageWidth, 34).stroke("#cbd5e1");
    doc.restore();

    const metaColW = pageWidth / 4;
    const metaFields = [
      { label: "PO Date", value: fmtDate(input.createdAt) },
      { label: "Expected Delivery", value: fmtDate(input.expectedDeliveryDate) },
      { label: "Requisition Ref", value: input.prNumber ?? "N/A" },
      { label: "RFQ / Quote Ref", value: [input.rfqNumber, input.quoteNumber].filter(Boolean).join(" / ") || "Direct PO" },
    ];
    metaFields.forEach((field, idx) => {
      const fx = left + idx * metaColW + 8;
      doc.fillColor("#64748b").font("Helvetica").fontSize(7.5).text(field.label, fx, y + 6, {
        width: metaColW - 14,
      });
      doc.fillColor("#0f172a").font("Helvetica-Bold").fontSize(8.5).text(field.value, fx, y + 18, {
        width: metaColW - 14,
      });
    });

    // Supplier & Delivery Warehouse Cards
    y += 44;
    const cardW = (pageWidth - 12) / 2;
    const cardH = 88;

    doc.save();
    doc.rect(left, y, cardW, cardH).stroke("#cbd5e1");
    doc.rect(left + cardW + 12, y, cardW, cardH).stroke("#cbd5e1");
    doc.restore();

    // Supplier Box
    doc.fillColor("#1d4ed8").font("Helvetica-Bold").fontSize(8).text("VENDOR / SUPPLIER", left + 10, y + 8);
    doc.fillColor("#0f172a").font("Helvetica-Bold").fontSize(9.5).text(
      input.supplier.legalName,
      left + 10,
      y + 21,
      { width: cardW - 20 }
    );
    doc.fillColor("#334155").font("Helvetica").fontSize(8);
    doc.text(
      `Code: ${input.supplier.supplierCode}${input.supplier.gstin ? `  |  GSTIN: ${input.supplier.gstin}` : ""}`,
      left + 10,
      y + 35,
      { width: cardW - 20 }
    );
    doc.text(
      `Email: ${input.supplier.email}${input.supplier.phone ? `  |  ${input.supplier.phone}` : ""}`,
      left + 10,
      y + 47,
      { width: cardW - 20 }
    );
    doc.text(
      `Address: ${fmtAddress(input.supplier.addresses?.[0])}`,
      left + 10,
      y + 59,
      { width: cardW - 20, height: 24 }
    );

    // Warehouse Box
    const whLeft = left + cardW + 12;
    doc.fillColor("#1d4ed8").font("Helvetica-Bold").fontSize(8).text("SHIP TO / DELIVERY WAREHOUSE", whLeft + 10, y + 8);
    doc.fillColor("#0f172a").font("Helvetica-Bold").fontSize(9.5).text(
      `${input.warehouse.name} (${input.warehouse.code})`,
      whLeft + 10,
      y + 21,
      { width: cardW - 20 }
    );
    doc.fillColor("#334155").font("Helvetica").fontSize(8);
    doc.text(`Address: ${fmtAddress(input.warehouse.address)}`, whLeft + 10, y + 36, {
      width: cardW - 20,
      height: 28,
    });
    doc.text(`Delivery Terms: ${input.deliveryTerms}`, whLeft + 10, y + 66, {
      width: cardW - 20,
      height: 18,
    });

    // Itemized Line Table
    y += cardH + 14;
    y = drawTableHeader(doc, y, left, pageWidth);

    input.items.forEach((item, idx) => {
      const rowH = 28;
      if (y + rowH > 725) {
        doc.addPage();
        y = 40;
        y = drawTableHeader(doc, y, left, pageWidth);
      }

      if (idx % 2 === 1) {
        doc.save();
        doc.rect(left, y, pageWidth, rowH).fill("#f8fafc");
        doc.restore();
      }
      doc.save();
      doc.moveTo(left, y + rowH).lineTo(left + pageWidth, y + rowH).stroke("#e2e8f0");
      doc.restore();

      doc.fillColor("#0f172a").font("Helvetica").fontSize(8);
      doc.text(String(item.lineNumber), left + 6, y + 9, { width: 22 });

      doc.font("Helvetica-Bold").text(item.sku, left + 30, y + 5, { width: 175 });
      doc.font("Helvetica").fillColor("#475569").fontSize(7.5).text(
        `${item.productName}${item.hsnSacCode ? ` (HSN: ${item.hsnSacCode})` : ""}`,
        left + 30,
        y + 15,
        { width: 175, lineBreak: false, ellipsis: true }
      );

      doc.fillColor("#0f172a").font("Helvetica").fontSize(8);
      doc.text(`${fmtNum(item.quantityOrdered, 2)} ${item.unit}`, left + 208, y + 9, {
        width: 65,
        align: "right",
      });
      doc.text(fmtNum(item.unitPrice, 2), left + 278, y + 9, {
        width: 72,
        align: "right",
      });
      doc.text(
        `${fmtNum(item.taxAmount, 2)} (${fmtNum(item.taxRate, 1)}%)`,
        left + 355,
        y + 9,
        { width: 70, align: "right" }
      );
      doc.font("Helvetica-Bold").text(fmtNum(item.lineTotal, 2), left + 430, y + 9, {
        width: pageWidth - 436,
        align: "right",
      });

      y += rowH;
    });

    // Ensure enough vertical space for totals + terms + approval stamp
    if (y + 190 > 780) {
      doc.addPage();
      y = 40;
    }

    y += 14;
    const summaryLeft = left + pageWidth - 220;
    const termsWidth = pageWidth - 236;

    // Terms Block (left)
    doc.save();
    doc.rect(left, y, termsWidth, 92).stroke("#cbd5e1");
    doc.restore();
    doc.fillColor("#1d4ed8").font("Helvetica-Bold").fontSize(8).text("COMMERCIAL TERMS", left + 10, y + 8);
    doc.fillColor("#0f172a").font("Helvetica-Bold").fontSize(8).text("Payment Terms:", left + 10, y + 23);
    doc.font("Helvetica").fillColor("#334155").text(input.paymentTerms, left + 82, y + 23, {
      width: termsWidth - 92,
    });
    doc.fillColor("#0f172a").font("Helvetica-Bold").text("Delivery Terms:", left + 10, y + 40);
    doc.font("Helvetica").fillColor("#334155").text(input.deliveryTerms, left + 82, y + 40, {
      width: termsWidth - 92,
      height: 44,
    });

    // Totals Block (right)
    doc.save();
    doc.rect(summaryLeft, y, 220, 92).fill("#f8fafc").stroke("#cbd5e1");
    doc.restore();

    const totalsRows = [
      { label: "Subtotal", value: fmtAmt(input.currency, input.subtotalAmount), bold: false },
      { label: "Tax (GST)", value: fmtAmt(input.currency, input.taxAmount), bold: false },
      { label: "Freight Charges", value: fmtAmt(input.currency, input.freightAmount), bold: false },
      { label: "Additional Charges", value: fmtAmt(input.currency, input.additionalCharges), bold: false },
    ];
    let ty = y + 8;
    totalsRows.forEach((row) => {
      doc.fillColor("#475569").font("Helvetica").fontSize(8).text(row.label, summaryLeft + 10, ty, {
        width: 95,
      });
      doc.fillColor("#0f172a").font("Helvetica").fontSize(8).text(row.value, summaryLeft + 108, ty, {
        width: 102,
        align: "right",
      });
      ty += 15;
    });

    doc.save();
    doc.moveTo(summaryLeft + 8, ty + 1).lineTo(summaryLeft + 212, ty + 1).stroke("#94a3b8");
    doc.restore();
    ty += 6;
    doc.fillColor("#0f172a").font("Helvetica-Bold").fontSize(9.5).text("Grand Total", summaryLeft + 10, ty, {
      width: 95,
    });
    doc.fillColor("#1d4ed8").font("Helvetica-Bold").fontSize(9.5).text(
      fmtAmt(input.currency, input.totalAmount),
      summaryLeft + 108,
      ty,
      { width: 102, align: "right" }
    );

    // Approval Stamp & Authorization Section
    y += 106;
    const isApprovedOrBeyond = ["APPROVED", "ISSUED", "ACKNOWLEDGED", "PARTIALLY_RECEIVED", "RECEIVED", "CLOSED"].includes(
      input.status
    );
    doc.save();
    doc.rect(left, y, pageWidth, 64).stroke(isApprovedOrBeyond ? "#16a34a" : "#94a3b8");
    doc.restore();

    doc.fillColor(isApprovedOrBeyond ? "#15803d" : "#475569")
      .font("Helvetica-Bold")
      .fontSize(9)
      .text(
        isApprovedOrBeyond ? "AUTHORIZED & APPROVED PURCHASE ORDER" : `AUTHORIZATION STATUS: ${input.status}`,
        left + 12,
        y + 10
      );

    doc.fillColor("#334155").font("Helvetica").fontSize(8);
    doc.text(`Prepared By: ${input.createdByName ?? "Procurement Team"}`, left + 12, y + 26, {
      width: 240,
    });
    doc.text(
      `Approved By: ${input.approvedByName ?? (isApprovedOrBeyond ? "Authorized Approver" : "Pending Approval")}`,
      left + 12,
      y + 40,
      { width: 240 }
    );
    doc.text(`Approved At: ${fmtDate(input.approvedAt)}`, left + 270, y + 26, { width: 230 });
    doc.text(`Issued At: ${fmtDate(input.issuedAt)}`, left + 270, y + 40, { width: 230 });

    // Footer
    doc.fillColor("#94a3b8").font("Helvetica").fontSize(7.5).text(
      `Generated electronically by ProcureFlow AI | ${input.poNumber} Rev #${input.revisionNumber}`,
      left,
      doc.page.height - 34,
      { width: pageWidth, align: "center" }
    );

    doc.end();
  });
}
