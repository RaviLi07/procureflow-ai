import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import { dec } from "@/lib/decimal";
import type { ProcurementAnalyticsResult } from "./analytics.service";

function fmtNum(value: string | number, decimals = 2): string {
  const num = dec(value).toNumber();
  if (!Number.isFinite(num)) return "0.00";
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(num);
}

function fmtMoney(currency: string, value: string | number): string {
  return `${currency} ${fmtNum(value, 2)}`;
}

function formatAppliedFiltersSummary(analytics: ProcurementAnalyticsResult): string {
  const f = analytics.appliedFilters;
  const parts: string[] = [];
  if (f.fiscalYear) parts.push(`FY: ${f.fiscalYear}`);
  if (f.startDate || f.endDate) {
    parts.push(`Date: ${f.startDate ?? "Start"} to ${f.endDate ?? "Present"}`);
  }
  if (f.departmentId) parts.push(`Dept: ${f.departmentId.slice(0, 8)}...`);
  if (f.supplierId) parts.push(`Supplier: ${f.supplierId.slice(0, 8)}...`);
  if (f.categoryId) parts.push(`Category: ${f.categoryId.slice(0, 8)}...`);
  return parts.length > 0 ? parts.join("  |  ") : "All Organization Records (Unfiltered)";
}

function styleExcelHeaderRow(row: ExcelJS.Row) {
  row.height = 24;
  row.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 10 };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF0F172A" },
    };
    cell.alignment = { vertical: "middle", horizontal: "left" };
    cell.border = {
      bottom: { style: "thin", color: { argb: "FF334155" } },
    };
  });
}

/**
 * Generates a multi-worksheet Excel (.xlsx) workbook buffer from live procurement analytics.
 */
export async function generateAnalyticsExcel(
  analyticsData: ProcurementAnalyticsResult,
  tenantName: string
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "ProcureFlow AI";
  workbook.created = new Date();

  const currency = analyticsData.currency || "INR";
  const generatedAt = new Date().toISOString().replace("T", " ").slice(0, 19) + " UTC";

  // 1. Overview KPIs
  const overviewSheet = workbook.addWorksheet("Overview KPIs", {
    views: [{ state: "frozen", ySplit: 5 }],
  });
  overviewSheet.columns = [
    { header: "Metric", key: "metric", width: 36 },
    { header: "Value", key: "value", width: 26 },
    { header: "Unit / Notes", key: "notes", width: 38 },
  ];

  // Insert metadata banner above header
  overviewSheet.spliceRows(1, 0,
    ["ProcureFlow AI - Executive Procurement Analytics"],
    [`Organization: ${tenantName}`],
    [`Currency: ${currency} | Generated: ${generatedAt}`],
    [`Filters: ${formatAppliedFiltersSummary(analyticsData)}`]
  );
  overviewSheet.getRow(1).font = { bold: true, size: 14, color: { argb: "FF1D4ED8" } };
  overviewSheet.getRow(2).font = { bold: true, size: 11, color: { argb: "FF0F172A" } };
  overviewSheet.getRow(3).font = { size: 9.5, color: { argb: "FF475569" } };
  overviewSheet.getRow(4).font = { size: 9.5, color: { argb: "FF475569" } };

  const overviewHeaderRow = overviewSheet.getRow(5);
  styleExcelHeaderRow(overviewHeaderRow);

  const s = analyticsData.summary;
  const kpiRows: Array<{ metric: string; value: number | string; notes: string; isMoney?: boolean }> = [
    {
      metric: "Total Procurement Spend",
      value: dec(s.totalProcurementSpend).toNumber(),
      notes: `${currency} (Approved/Issued/Received POs)`,
      isMoney: true,
    },
    {
      metric: "Monthly Purchasing Total",
      value: dec(s.monthlyPurchasingTotal).toNumber(),
      notes: `${currency} (Target/Current Month POs)`,
      isMoney: true,
    },
    {
      metric: "Budget Allocated",
      value: dec(s.budgetAllocated).toNumber(),
      notes: `${currency} across filtered budgets`,
      isMoney: true,
    },
    {
      metric: "Budget Reserved",
      value: dec(s.budgetReserved).toNumber(),
      notes: `${currency} held for pending requisitions`,
      isMoney: true,
    },
    {
      metric: "Budget Spent",
      value: dec(s.budgetSpent).toNumber(),
      notes: `${currency} committed against issued POs`,
      isMoney: true,
    },
    {
      metric: "Budget Utilization %",
      value: s.budgetUtilizationPct,
      notes: "(Reserved + Spent) / Allocated",
    },
    {
      metric: "Pending Requisitions",
      value: s.pendingRequisitions,
      notes: "Submitted or awaiting approval",
    },
    {
      metric: "Approved Requisitions",
      value: s.approvedRequisitions,
      notes: "Approved / converted to RFQ or PO",
    },
    {
      metric: "Active Purchase Orders",
      value: s.activePurchaseOrders,
      notes: "Open orders in pipeline",
    },
    {
      metric: "Pending Deliveries",
      value: s.pendingDeliveries,
      notes: "Issued / Acknowledged / Partially Received POs",
    },
    {
      metric: "Total Inventory Valuation",
      value: dec(s.totalInventoryValuation).toNumber(),
      notes: `${currency} live stock ledger valuation`,
      isMoney: true,
    },
    {
      metric: "Stock Shortage Alerts",
      value: s.stockShortageCount,
      notes: "Active products at or below reorder level",
    },
    {
      metric: "Invoice Discrepancies Flagged",
      value: analyticsData.recentDiscrepancies,
      notes: "Invoices with 3-way match variance flags",
    },
  ];

  for (const kpi of kpiRows) {
    const row = overviewSheet.addRow([kpi.metric, kpi.value, kpi.notes]);
    const valCell = row.getCell(2);
    valCell.alignment = { horizontal: "right" };
    if (kpi.isMoney) {
      valCell.numFmt = "#,##0.00";
    } else if (kpi.metric.includes("%")) {
      valCell.numFmt = "0.00";
    } else {
      valCell.numFmt = "#,##0";
    }
  }

  // 2. Monthly Trends
  const trendsSheet = workbook.addWorksheet("Monthly Trends", {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  trendsSheet.columns = [
    { header: "Month (UTC)", key: "month", width: 18 },
    { header: `PO Spend (${currency})`, key: "poSpend", width: 22 },
    { header: `Invoice Spend (${currency})`, key: "invoiceSpend", width: 22 },
    { header: "Order Count", key: "orderCount", width: 16 },
  ];
  styleExcelHeaderRow(trendsSheet.getRow(1));

  for (const m of analyticsData.monthlyTrends) {
    const row = trendsSheet.addRow({
      month: m.month,
      poSpend: dec(m.poSpend).toNumber(),
      invoiceSpend: dec(m.invoiceSpend).toNumber(),
      orderCount: m.orderCount,
    });
    row.getCell(2).numFmt = "#,##0.00";
    row.getCell(3).numFmt = "#,##0.00";
    row.getCell(4).numFmt = "#,##0";
  }

  // 3. Department Budgets
  const deptSheet = workbook.addWorksheet("Department Budgets", {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  deptSheet.columns = [
    { header: "Department Code", key: "departmentCode", width: 18 },
    { header: "Department Name", key: "departmentName", width: 32 },
    { header: `Allocated (${currency})`, key: "allocated", width: 20 },
    { header: `Reserved (${currency})`, key: "reserved", width: 20 },
    { header: `Spent (${currency})`, key: "spent", width: 20 },
    { header: "Utilization %", key: "utilizationPct", width: 16 },
    { header: "Requisitions", key: "requisitionCount", width: 16 },
  ];
  styleExcelHeaderRow(deptSheet.getRow(1));

  for (const d of analyticsData.departmentSpend) {
    const row = deptSheet.addRow({
      departmentCode: d.departmentCode,
      departmentName: d.departmentName,
      allocated: dec(d.allocated).toNumber(),
      reserved: dec(d.reserved).toNumber(),
      spent: dec(d.spent).toNumber(),
      utilizationPct: d.utilizationPct,
      requisitionCount: d.requisitionCount,
    });
    row.getCell(3).numFmt = "#,##0.00";
    row.getCell(4).numFmt = "#,##0.00";
    row.getCell(5).numFmt = "#,##0.00";
    row.getCell(6).numFmt = "0.00";
    row.getCell(7).numFmt = "#,##0";
  }

  // 4. Supplier Scorecards
  const supplierSheet = workbook.addWorksheet("Supplier Scorecards", {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  supplierSheet.columns = [
    { header: "Supplier Code", key: "supplierCode", width: 18 },
    { header: "Legal Name", key: "legalName", width: 34 },
    { header: "Performance Score", key: "performanceScore", width: 18 },
    { header: "On-Time Delivery %", key: "onTimeDeliveryRate", width: 20 },
    { header: "Quality Rating %", key: "qualityRating", width: 18 },
    { header: "PO Count", key: "poCount", width: 14 },
    { header: `Total Spend (${currency})`, key: "totalSpend", width: 22 },
  ];
  styleExcelHeaderRow(supplierSheet.getRow(1));

  for (const sup of analyticsData.supplierPerformance) {
    const row = supplierSheet.addRow({
      supplierCode: sup.supplierCode,
      legalName: sup.legalName,
      performanceScore: dec(sup.performanceScore).toNumber(),
      onTimeDeliveryRate: dec(sup.onTimeDeliveryRate).toNumber(),
      qualityRating: dec(sup.qualityRating).toNumber(),
      poCount: sup.poCount,
      totalSpend: dec(sup.totalSpend).toNumber(),
    });
    row.getCell(3).numFmt = "0.00";
    row.getCell(4).numFmt = "0.00";
    row.getCell(5).numFmt = "0.00";
    row.getCell(6).numFmt = "#,##0";
    row.getCell(7).numFmt = "#,##0.00";
  }

  // 5. Stock Shortages
  const shortageSheet = workbook.addWorksheet("Stock Shortages", {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  shortageSheet.columns = [
    { header: "SKU", key: "sku", width: 18 },
    { header: "Product Name", key: "name", width: 34 },
    { header: "Category", key: "categoryName", width: 24 },
    { header: "Unit", key: "unitOfMeasure", width: 12 },
    { header: "On Hand", key: "totalOnHand", width: 14 },
    { header: "Reorder Level", key: "reorderLevel", width: 15 },
    { header: "Shortage Qty", key: "shortageQuantity", width: 15 },
    { header: "Suggested Order Qty", key: "suggestedOrderQuantity", width: 20 },
    { header: `Est. Restock Cost (${currency})`, key: "estimatedRestockCost", width: 24 },
    { header: "Severity", key: "severity", width: 18 },
  ];
  styleExcelHeaderRow(shortageSheet.getRow(1));

  for (const item of analyticsData.inventoryHealth.shortageItems) {
    const row = shortageSheet.addRow({
      sku: item.sku,
      name: item.name,
      categoryName: item.categoryName ?? "Uncategorized",
      unitOfMeasure: item.unitOfMeasure,
      totalOnHand: dec(item.totalOnHand).toNumber(),
      reorderLevel: dec(item.reorderLevel).toNumber(),
      shortageQuantity: dec(item.shortageQuantity).toNumber(),
      suggestedOrderQuantity: dec(item.suggestedOrderQuantity).toNumber(),
      estimatedRestockCost: dec(item.estimatedRestockCost).toNumber(),
      severity: item.severity,
    });
    row.getCell(5).numFmt = "#,##0.00";
    row.getCell(6).numFmt = "#,##0.00";
    row.getCell(7).numFmt = "#,##0.00";
    row.getCell(8).numFmt = "#,##0.00";
    row.getCell(9).numFmt = "#,##0.00";
  }

  const rawBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.isBuffer(rawBuffer) ? rawBuffer : Buffer.from(rawBuffer);
}

function drawSectionHeading(
  doc: PDFKit.PDFDocument,
  title: string,
  left: number,
  y: number,
  width: number
): number {
  doc.save();
  doc.fillColor("#1d4ed8").font("Helvetica-Bold").fontSize(10.5).text(title, left, y);
  doc.moveTo(left, y + 15).lineTo(left + width, y + 15).stroke("#cbd5e1");
  doc.restore();
  return y + 22;
}

/**
 * Generates an executive Procurement Analytics PDF report buffer using pdfkit.
 */
export async function generateAnalyticsPdf(
  analyticsData: ProcurementAnalyticsResult,
  tenantName: string
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margin: 40,
      bufferPages: true,
      info: {
        Title: `Procurement Analytics Report - ${tenantName}`,
        Author: "ProcureFlow AI",
        Subject: "Executive Procurement & Inventory Analytics",
      },
    });

    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer | Uint8Array) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", (err) => reject(err));

    const left = 40;
    const pageWidth = doc.page.width - 80;
    const pageBottomLimit = doc.page.height - 60;
    const currency = analyticsData.currency || "INR";
    const generatedAt = new Date().toISOString().replace("T", " ").slice(0, 19) + " UTC";

    const ensureSpace = (currentY: number, needed: number): number => {
      if (currentY + needed > pageBottomLimit) {
        doc.addPage();
        return 42;
      }
      return currentY;
    };

    // Header Banner
    doc.save();
    doc.rect(left, 36, pageWidth, 68).fill("#f8fafc");
    doc.rect(left, 36, pageWidth, 4).fill("#1d4ed8");
    doc.restore();

    doc.fillColor("#0f172a").font("Helvetica-Bold").fontSize(14).text(tenantName, left + 12, 48, {
      width: 280,
    });
    doc.fillColor("#475569").font("Helvetica").fontSize(8).text(
      `Generated: ${generatedAt}  |  Currency: ${currency}`,
      left + 12,
      67,
      { width: 290 }
    );
    doc.text(`Scope: ${formatAppliedFiltersSummary(analyticsData)}`, left + 12, 80, {
      width: pageWidth - 24,
      lineBreak: false,
      ellipsis: true,
    });

    doc.fillColor("#1d4ed8").font("Helvetica-Bold").fontSize(12).text(
      "EXECUTIVE ANALYTICS",
      left + 300,
      48,
      { width: pageWidth - 312, align: "right" }
    );
    doc.fillColor("#64748b").font("Helvetica").fontSize(8).text(
      "ProcureFlow AI Intelligence",
      left + 300,
      65,
      { width: pageWidth - 312, align: "right" }
    );

    let y = 118;
    y = drawSectionHeading(doc, "1. Executive KPI Summary", left, y, pageWidth);

    const s = analyticsData.summary;
    const kpiCards = [
      { label: "Total Procurement Spend", value: fmtMoney(currency, s.totalProcurementSpend) },
      { label: "Monthly Purchasing Total", value: fmtMoney(currency, s.monthlyPurchasingTotal) },
      { label: "Budget Utilization", value: `${fmtNum(s.budgetUtilizationPct, 2)}% (${fmtMoney(currency, s.budgetSpent)} spent)` },
      { label: "Budget Allocated / Reserved", value: `${fmtMoney(currency, s.budgetAllocated)} / ${fmtMoney(currency, s.budgetReserved)}` },
      { label: "Requisitions (Pending / Approved)", value: `${s.pendingRequisitions} pending  |  ${s.approvedRequisitions} approved` },
      { label: "POs (Active / Pending Delivery)", value: `${s.activePurchaseOrders} active  |  ${s.pendingDeliveries} pending` },
      { label: "Inventory Valuation", value: fmtMoney(currency, s.totalInventoryValuation) },
      { label: "Alerts (Shortages / Discrepancies)", value: `${s.stockShortageCount} shortages  |  ${analyticsData.recentDiscrepancies} invoice flags` },
    ];

    const colW = (pageWidth - 10) / 2;
    for (let i = 0; i < kpiCards.length; i += 2) {
      y = ensureSpace(y, 44);
      for (let j = 0; j < 2; j++) {
        const card = kpiCards[i + j];
        if (!card) continue;
        const cx = left + j * (colW + 10);
        doc.save();
        doc.rect(cx, y, colW, 38).fill("#f8fafc").stroke("#cbd5e1");
        doc.restore();
        doc.fillColor("#64748b").font("Helvetica").fontSize(7.5).text(card.label, cx + 8, y + 6, {
          width: colW - 16,
        });
        doc.fillColor("#0f172a").font("Helvetica-Bold").fontSize(9.5).text(card.value, cx + 8, y + 18, {
          width: colW - 16,
          lineBreak: false,
          ellipsis: true,
        });
      }
      y += 44;
    }

    // 2. Department Spend & Budget Utilization
    y += 8;
    y = ensureSpace(y, 65);
    y = drawSectionHeading(doc, "2. Department Spend & Budget Utilization", left, y, pageWidth);

    const drawDeptHeader = (hy: number) => {
      doc.save();
      doc.rect(left, hy, pageWidth, 20).fill("#0f172a");
      doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(7.5);
      doc.text("Department", left + 6, hy + 6, { width: 145 });
      doc.text("Allocated", left + 155, hy + 6, { width: 82, align: "right" });
      doc.text("Reserved", left + 240, hy + 6, { width: 78, align: "right" });
      doc.text("Spent", left + 322, hy + 6, { width: 82, align: "right" });
      doc.text("Util %", left + 408, hy + 6, { width: 50, align: "right" });
      doc.text("PRs", left + 462, hy + 6, { width: pageWidth - 468, align: "right" });
      doc.restore();
      return hy + 20;
    };

    if (analyticsData.departmentSpend.length === 0) {
      doc.fillColor("#64748b").font("Helvetica").fontSize(8.5).text("No department budget records found.", left, y);
      y += 18;
    } else {
      y = drawDeptHeader(y);
      analyticsData.departmentSpend.forEach((dept, idx) => {
        if (y + 20 > pageBottomLimit) {
          doc.addPage();
          y = 42;
          y = drawDeptHeader(y);
        }
        if (idx % 2 === 1) {
          doc.save();
          doc.rect(left, y, pageWidth, 20).fill("#f8fafc");
          doc.restore();
        }
        doc.save();
        doc.moveTo(left, y + 20).lineTo(left + pageWidth, y + 20).stroke("#e2e8f0");
        doc.restore();

        doc.fillColor("#0f172a").font("Helvetica").fontSize(8);
        doc.text(`${dept.departmentCode} - ${dept.departmentName}`, left + 6, y + 6, {
          width: 145,
          lineBreak: false,
          ellipsis: true,
        });
        doc.text(fmtNum(dept.allocated), left + 155, y + 6, { width: 82, align: "right" });
        doc.text(fmtNum(dept.reserved), left + 240, y + 6, { width: 78, align: "right" });
        doc.text(fmtNum(dept.spent), left + 322, y + 6, { width: 82, align: "right" });
        doc.font("Helvetica-Bold").text(`${fmtNum(dept.utilizationPct, 1)}%`, left + 408, y + 6, {
          width: 50,
          align: "right",
        });
        doc.font("Helvetica").text(String(dept.requisitionCount), left + 462, y + 6, {
          width: pageWidth - 468,
          align: "right",
        });
        y += 20;
      });
    }

    // 3. Top Suppliers Performance
    y += 14;
    y = ensureSpace(y, 65);
    y = drawSectionHeading(doc, "3. Supplier Performance Scorecard", left, y, pageWidth);

    const drawSupHeader = (hy: number) => {
      doc.save();
      doc.rect(left, hy, pageWidth, 20).fill("#0f172a");
      doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(7.5);
      doc.text("Supplier", left + 6, hy + 6, { width: 175 });
      doc.text("Score", left + 185, hy + 6, { width: 55, align: "right" });
      doc.text("On-Time %", left + 245, hy + 6, { width: 65, align: "right" });
      doc.text("Quality %", left + 315, hy + 6, { width: 65, align: "right" });
      doc.text("POs", left + 385, hy + 6, { width: 40, align: "right" });
      doc.text(`Total Spend (${currency})`, left + 430, hy + 6, {
        width: pageWidth - 436,
        align: "right",
      });
      doc.restore();
      return hy + 20;
    };

    const topSuppliers = analyticsData.supplierPerformance.slice(0, 15);
    if (topSuppliers.length === 0) {
      doc.fillColor("#64748b").font("Helvetica").fontSize(8.5).text("No supplier records found.", left, y);
      y += 18;
    } else {
      y = drawSupHeader(y);
      topSuppliers.forEach((sup, idx) => {
        if (y + 20 > pageBottomLimit) {
          doc.addPage();
          y = 42;
          y = drawSupHeader(y);
        }
        if (idx % 2 === 1) {
          doc.save();
          doc.rect(left, y, pageWidth, 20).fill("#f8fafc");
          doc.restore();
        }
        doc.save();
        doc.moveTo(left, y + 20).lineTo(left + pageWidth, y + 20).stroke("#e2e8f0");
        doc.restore();

        doc.fillColor("#0f172a").font("Helvetica").fontSize(8);
        doc.text(`${sup.supplierCode} - ${sup.legalName}`, left + 6, y + 6, {
          width: 175,
          lineBreak: false,
          ellipsis: true,
        });
        doc.text(fmtNum(sup.performanceScore, 1), left + 185, y + 6, { width: 55, align: "right" });
        doc.text(`${fmtNum(sup.onTimeDeliveryRate, 1)}%`, left + 245, y + 6, {
          width: 65,
          align: "right",
        });
        doc.text(`${fmtNum(sup.qualityRating, 1)}%`, left + 315, y + 6, {
          width: 65,
          align: "right",
        });
        doc.text(String(sup.poCount), left + 385, y + 6, { width: 40, align: "right" });
        doc.font("Helvetica-Bold").text(fmtNum(sup.totalSpend), left + 430, y + 6, {
          width: pageWidth - 436,
          align: "right",
        });
        y += 20;
      });
    }

    // 4. Monthly Spend Trends (if present)
    if (analyticsData.monthlyTrends.length > 0) {
      y += 14;
      y = ensureSpace(y, 65);
      y = drawSectionHeading(doc, "4. Monthly Spend Trends", left, y, pageWidth);

      const drawTrendHeader = (hy: number) => {
        doc.save();
        doc.rect(left, hy, pageWidth, 20).fill("#0f172a");
        doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(7.5);
        doc.text("Month", left + 6, hy + 6, { width: 120 });
        doc.text(`PO Spend (${currency})`, left + 135, hy + 6, { width: 130, align: "right" });
        doc.text(`Invoice Spend (${currency})`, left + 275, hy + 6, { width: 130, align: "right" });
        doc.text("PO Count", left + 415, hy + 6, { width: pageWidth - 421, align: "right" });
        doc.restore();
        return hy + 20;
      };

      y = drawTrendHeader(y);
      analyticsData.monthlyTrends.forEach((m, idx) => {
        if (y + 20 > pageBottomLimit) {
          doc.addPage();
          y = 42;
          y = drawTrendHeader(y);
        }
        if (idx % 2 === 1) {
          doc.save();
          doc.rect(left, y, pageWidth, 20).fill("#f8fafc");
          doc.restore();
        }
        doc.save();
        doc.moveTo(left, y + 20).lineTo(left + pageWidth, y + 20).stroke("#e2e8f0");
        doc.restore();

        doc.fillColor("#0f172a").font("Helvetica").fontSize(8);
        doc.text(m.month, left + 6, y + 6, { width: 120 });
        doc.text(fmtNum(m.poSpend), left + 135, y + 6, { width: 130, align: "right" });
        doc.text(fmtNum(m.invoiceSpend), left + 275, y + 6, { width: 130, align: "right" });
        doc.text(String(m.orderCount), left + 415, y + 6, {
          width: pageWidth - 421,
          align: "right",
        });
        y += 20;
      });
    }

    // 5. Inventory Shortages
    y += 14;
    y = ensureSpace(y, 65);
    y = drawSectionHeading(doc, "5. Inventory Health & Stock Shortages", left, y, pageWidth);

    const drawShortageHeader = (hy: number) => {
      doc.save();
      doc.rect(left, hy, pageWidth, 20).fill("#0f172a");
      doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(7.5);
      doc.text("SKU / Product", left + 6, hy + 6, { width: 175 });
      doc.text("On Hand", left + 185, hy + 6, { width: 65, align: "right" });
      doc.text("Reorder Lvl", left + 255, hy + 6, { width: 65, align: "right" });
      doc.text("Shortage", left + 325, hy + 6, { width: 65, align: "right" });
      doc.text("Severity", left + 398, hy + 6, { width: pageWidth - 404, align: "right" });
      doc.restore();
      return hy + 20;
    };

    if (analyticsData.inventoryHealth.shortageItems.length === 0) {
      doc.fillColor("#15803d").font("Helvetica").fontSize(8.5).text(
        "All active catalog items are currently stocked above reorder thresholds.",
        left,
        y
      );
    } else {
      y = drawShortageHeader(y);
      analyticsData.inventoryHealth.shortageItems.slice(0, 25).forEach((item, idx) => {
        if (y + 20 > pageBottomLimit) {
          doc.addPage();
          y = 42;
          y = drawShortageHeader(y);
        }
        if (idx % 2 === 1) {
          doc.save();
          doc.rect(left, y, pageWidth, 20).fill("#f8fafc");
          doc.restore();
        }
        doc.save();
        doc.moveTo(left, y + 20).lineTo(left + pageWidth, y + 20).stroke("#e2e8f0");
        doc.restore();

        doc.fillColor("#0f172a").font("Helvetica").fontSize(8);
        doc.text(`${item.sku} - ${item.name}`, left + 6, y + 6, {
          width: 175,
          lineBreak: false,
          ellipsis: true,
        });
        doc.text(fmtNum(item.totalOnHand, 2), left + 185, y + 6, { width: 65, align: "right" });
        doc.text(fmtNum(item.reorderLevel, 2), left + 255, y + 6, { width: 65, align: "right" });
        doc.text(fmtNum(item.shortageQuantity, 2), left + 325, y + 6, {
          width: 65,
          align: "right",
        });
        doc.fillColor(item.severity === "OUT_OF_STOCK" ? "#b91c1c" : "#b45309")
          .font("Helvetica-Bold")
          .text(item.severity.replace(/_/g, " "), left + 398, y + 6, {
            width: pageWidth - 404,
            align: "right",
          });
        y += 20;
      });
    }

    // Footer across all buffered pages
    const pageRange = doc.bufferedPageRange();
    for (let i = pageRange.start; i < pageRange.start + pageRange.count; i++) {
      doc.switchToPage(i);
      doc.fillColor("#94a3b8").font("Helvetica").fontSize(7.5).text(
        `ProcureFlow AI Executive Analytics | ${tenantName} | Page ${i + 1} of ${pageRange.count}`,
        left,
        doc.page.height - 32,
        { width: pageWidth, align: "center" }
      );
    }

    doc.end();
  });
}
