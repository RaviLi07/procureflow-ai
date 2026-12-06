import { calcLineTax, dec, money } from "@/lib/decimal";

export interface OcrExtractedLineItem {
  description: string;
  quantity: string;
  unitPrice: string;
  taxRate: string;
  taxAmount: string;
  lineTotal: string;
}

export interface OcrConfidenceBreakdown {
  overall: number;
  level: "HIGH" | "MEDIUM" | "LOW";
  matchedFieldsCount: number;
  fields: {
    supplierInvoiceNumber: number;
    supplierGstin: number;
    invoiceDate: number;
    dueDate: number;
    totals: number;
    lineItems: number;
  };
  warnings: string[];
}

export interface OcrExtractedInvoiceResult {
  fileName: string | null;
  format: "JSON" | "TEXT";
  supplierInvoiceNumber: string | null;
  supplierGstin: string | null;
  poNumber: string | null;
  invoiceDate: string | null;
  dueDate: string | null;
  currency: string;
  subtotalAmount: string | null;
  taxAmount: string | null;
  totalAmount: string | null;
  items: OcrExtractedLineItem[];
  confidence: OcrConfidenceBreakdown;
  sanitizedText: string;
}

const GSTIN_REGEX = /\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/i;

const MONTH_MAP: Record<string, string> = {
  jan: "01",
  january: "01",
  feb: "02",
  february: "02",
  mar: "03",
  march: "03",
  apr: "04",
  april: "04",
  may: "05",
  jun: "06",
  june: "06",
  jul: "07",
  july: "07",
  aug: "08",
  august: "08",
  sep: "09",
  sept: "09",
  september: "09",
  oct: "10",
  october: "10",
  nov: "11",
  november: "11",
  dec: "12",
  december: "12",
};

/**
 * Strips script/style blocks, HTML tags, inline event handlers, and unsafe URI schemes
 * to prevent XSS while preserving line breaks for structured invoice parsing.
 */
export function sanitizeInvoiceText(raw: string): string {
  if (!raw) return "";

  let cleaned = raw
    .replace(/\u0000/g, "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/javascript\s*:/gi, "")
    .replace(/vbscript\s*:/gi, "")
    .replace(/data\s*:\s*text\/html/gi, "")
    .replace(/\bon[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");

  // Decode common HTML entities safely without introducing tags
  cleaned = cleaned
    .replace(/&amp;/gi, "&")
    .replace(/&nbsp;/gi, " ")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, "(")
    .replace(/&gt;/gi, ")");

  // Normalize line endings and collapse excessive horizontal whitespace
  return cleaned
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter((line, idx, arr) => line.length > 0 || (idx > 0 && arr[idx - 1].length > 0))
    .join("\n")
    .trim();
}

function sanitizeFieldString(value: unknown, maxLen = 250): string {
  if (typeof value !== "string" && typeof value !== "number") return "";
  const sanitized = sanitizeInvoiceText(String(value)).replace(/\n+/g, " ").trim();
  return sanitized.slice(0, maxLen);
}

function decodeRawInput(rawInput: string | Buffer, fileName?: string): string {
  if (typeof rawInput === "string") {
    return rawInput;
  }
  const utf8 = rawInput.toString("utf8");
  const isPdf =
    (fileName?.toLowerCase().endsWith(".pdf") ?? false) || utf8.startsWith("%PDF-");

  if (!isPdf) {
    return utf8;
  }

  // Extract printable text literals from PDF content streams when raw PDF bytes are uploaded
  const literalMatches: string[] = [];
  const parenRegex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)/g;
  let match: RegExpExecArray | null;
  while ((match = parenRegex.exec(utf8)) !== null) {
    const token = match[1]
      .replace(/\\n/g, "\n")
      .replace(/\\r/g, "\n")
      .replace(/\\t/g, " ")
      .replace(/\\([()\\])/g, "$1")
      .replace(/[^\x20-\x7E\n]/g, " ")
      .trim();
    if (token.length >= 2 && /[a-zA-Z0-9]/.test(token)) {
      literalMatches.push(token);
    }
  }

  if (literalMatches.length > 0) {
    return literalMatches.join("\n");
  }

  return utf8.replace(/[^\x20-\x7E\n\r\t]/g, " ");
}

function normalizeDateString(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const text = sanitizeFieldString(raw, 60);
  if (!text) return null;

  // YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = text.match(/\b(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})\b/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && year >= 1990 && year <= 2100) {
      return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }

  // DD/MM/YYYY or DD-MM-YYYY
  const dmyMatch = text.match(/\b(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})\b/);
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = Number(dmyMatch[2]);
    const year = Number(dmyMatch[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && year >= 1990 && year <= 2100) {
      return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }

  // DD MMM YYYY (e.g. 05 Dec 2026)
  const dMonYMatch = text.match(/\b(\d{1,2})\s+([A-Za-z]{3,9}),?\s+(\d{4})\b/);
  if (dMonYMatch) {
    const day = Number(dMonYMatch[1]);
    const monthStr = MONTH_MAP[dMonYMatch[2].toLowerCase()];
    const year = Number(dMonYMatch[3]);
    if (monthStr && day >= 1 && day <= 31 && year >= 1990 && year <= 2100) {
      return `${String(year).padStart(4, "0")}-${monthStr}-${String(day).padStart(2, "0")}`;
    }
  }

  // MMM DD, YYYY (e.g. Dec 05, 2026)
  const monDYMatch = text.match(/\b([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})\b/);
  if (monDYMatch) {
    const monthStr = MONTH_MAP[monDYMatch[1].toLowerCase()];
    const day = Number(monDYMatch[2]);
    const year = Number(monDYMatch[3]);
    if (monthStr && day >= 1 && day <= 31 && year >= 1990 && year <= 2100) {
      return `${String(year).padStart(4, "0")}-${monthStr}-${String(day).padStart(2, "0")}`;
    }
  }

  return null;
}

function parseAmountToken(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < 0) return null;
    return money(raw);
  }
  const str = String(raw).trim();
  if (!str) return null;
  const cleaned = str.replace(/[₹$€£,\s]|INR|USD|EUR|GBP|Rs\.?/gi, "");
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  return money(cleaned);
}

function parsePositiveNumberToken(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const cleaned = String(raw).replace(/[,\s%]/g, "").trim();
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  return dec(cleaned).toFixed(4);
}

function detectCurrency(text: string): string {
  if (/\bUSD\b|\$/i.test(text)) return "USD";
  if (/\bEUR\b|€/i.test(text)) return "EUR";
  if (/\bGBP\b|£/i.test(text)) return "GBP";
  return "INR";
}

function buildConfidence(params: {
  supplierInvoiceNumber: string | null;
  supplierGstin: string | null;
  invoiceDate: string | null;
  dueDate: string | null;
  subtotalAmount: string | null;
  taxAmount: string | null;
  totalAmount: string | null;
  items: OcrExtractedLineItem[];
  isJson: boolean;
}): OcrConfidenceBreakdown {
  const warnings: string[] = [];

  const invNumScore = params.supplierInvoiceNumber ? (params.isJson ? 1 : 0.92) : 0;
  const gstinScore = params.supplierGstin ? 0.98 : 0;
  const invDateScore = params.invoiceDate ? 0.92 : 0;
  const dueDateScore = params.dueDate ? 0.88 : 0;

  let totalsScore = 0;
  if (params.totalAmount && params.subtotalAmount && params.taxAmount) {
    const sumCheck = dec(params.subtotalAmount).plus(dec(params.taxAmount));
    const diff = sumCheck.minus(dec(params.totalAmount)).abs();
    totalsScore = diff.lte(0.05) ? 0.96 : 0.72;
    if (diff.gt(0.05)) {
      warnings.push("Extracted subtotal + tax does not match extracted total amount.");
    }
  } else if (params.totalAmount || params.subtotalAmount) {
    totalsScore = 0.6;
  }

  const lineItemsScore = params.items.length > 0 ? (params.isJson ? 0.98 : 0.86) : 0;

  if (!params.supplierInvoiceNumber) warnings.push("Could not detect supplier invoice number.");
  if (!params.supplierGstin) warnings.push("No valid 15-character GSTIN detected.");
  if (!params.invoiceDate) warnings.push("Could not detect invoice date.");
  if (!params.totalAmount) warnings.push("Could not detect invoice total amount.");
  if (params.items.length === 0) warnings.push("No structured line items detected.");

  const weights = {
    supplierInvoiceNumber: 0.22,
    supplierGstin: 0.14,
    invoiceDate: 0.14,
    dueDate: 0.08,
    totals: 0.22,
    lineItems: 0.2,
  };

  const overall = Number(
    (
      invNumScore * weights.supplierInvoiceNumber +
      gstinScore * weights.supplierGstin +
      invDateScore * weights.invoiceDate +
      dueDateScore * weights.dueDate +
      totalsScore * weights.totals +
      lineItemsScore * weights.lineItems
    ).toFixed(2)
  );

  const matchedFieldsCount = [
    params.supplierInvoiceNumber,
    params.supplierGstin,
    params.invoiceDate,
    params.dueDate,
    params.totalAmount,
    params.items.length > 0 ? "items" : null,
  ].filter(Boolean).length;

  const level: "HIGH" | "MEDIUM" | "LOW" =
    overall >= 0.75 ? "HIGH" : overall >= 0.45 ? "MEDIUM" : "LOW";

  return {
    overall,
    level,
    matchedFieldsCount,
    fields: {
      supplierInvoiceNumber: invNumScore,
      supplierGstin: gstinScore,
      invoiceDate: invDateScore,
      dueDate: dueDateScore,
      totals: totalsScore,
      lineItems: lineItemsScore,
    },
    warnings,
  };
}

function tryParseJsonInvoice(
  sanitizedText: string,
  fileName: string | null
): OcrExtractedInvoiceResult | null {
  if (!sanitizedText.startsWith("{")) return null;
  let parsed: Record<string, unknown>;
  try {
    const candidate = JSON.parse(sanitizedText);
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
      return null;
    }
    parsed = candidate as Record<string, unknown>;
  } catch {
    return null;
  }

  const rawInvNum =
    parsed.supplierInvoiceNumber ??
    parsed.invoiceNumber ??
    parsed.invoice_number ??
    parsed.invNo ??
    parsed.invoiceNo;
  const supplierInvoiceNumber = rawInvNum ? sanitizeFieldString(rawInvNum, 100) || null : null;

  const rawGstin = parsed.supplierGstin ?? parsed.gstin ?? parsed.supplier_gstin;
  const gstinCandidate = rawGstin ? sanitizeFieldString(rawGstin, 30).toUpperCase() : "";
  const gstinMatch = gstinCandidate.match(GSTIN_REGEX);
  const supplierGstin = gstinMatch ? gstinMatch[1].toUpperCase() : null;

  const rawPoNum = parsed.poNumber ?? parsed.po_number ?? parsed.purchaseOrderNumber;
  const poNumber = rawPoNum ? sanitizeFieldString(rawPoNum, 80) || null : null;

  const invoiceDate = normalizeDateString(
    String(parsed.invoiceDate ?? parsed.invoice_date ?? parsed.date ?? "")
  );
  const dueDate = normalizeDateString(
    String(parsed.dueDate ?? parsed.due_date ?? parsed.paymentDueDate ?? "")
  );
  const currency = sanitizeFieldString(parsed.currency ?? "INR", 10).toUpperCase() || "INR";

  const rawItems = Array.isArray(parsed.items)
    ? parsed.items
    : Array.isArray(parsed.lineItems)
      ? parsed.lineItems
      : Array.isArray(parsed.line_items)
        ? parsed.line_items
        : [];

  const items: OcrExtractedLineItem[] = [];
  for (const row of rawItems) {
    if (!row || typeof row !== "object") continue;
    const item = row as Record<string, unknown>;
    const description =
      sanitizeFieldString(item.description ?? item.name ?? item.item ?? "Line Item", 250) ||
      "Line Item";
    const quantity = parsePositiveNumberToken(item.quantity ?? item.qty ?? 1) ?? "1.0000";
    const unitPrice =
      parseAmountToken(item.unitPrice ?? item.unit_price ?? item.rate ?? item.price ?? 0) ??
      "0.0000";
    const taxRate =
      parsePositiveNumberToken(item.taxRate ?? item.tax_rate ?? item.gstRate ?? 18) ?? "18.0000";

    const computed = calcLineTax(quantity, unitPrice, taxRate);
    const explicitTax = parseAmountToken(item.taxAmount ?? item.tax_amount);
    const explicitTotal = parseAmountToken(item.lineTotal ?? item.line_total ?? item.total);

    items.push({
      description,
      quantity,
      unitPrice,
      taxRate,
      taxAmount: explicitTax ?? computed.taxAmount,
      lineTotal:
        explicitTotal ??
        (explicitTax
          ? dec(computed.subtotal).plus(dec(explicitTax)).toFixed(4)
          : computed.lineTotal),
    });
  }

  let subtotalAmount = parseAmountToken(
    parsed.subtotalAmount ?? parsed.subtotal_amount ?? parsed.subtotal ?? parsed.subTotal
  );
  let taxAmount = parseAmountToken(
    parsed.taxAmount ?? parsed.tax_amount ?? parsed.tax ?? parsed.gstAmount
  );
  let totalAmount = parseAmountToken(
    parsed.totalAmount ?? parsed.total_amount ?? parsed.total ?? parsed.grandTotal
  );

  if (items.length > 0) {
    const lineSubSum = items.reduce(
      (acc, i) => acc.plus(dec(i.quantity).times(dec(i.unitPrice))),
      dec(0)
    );
    const lineTaxSum = items.reduce((acc, i) => acc.plus(dec(i.taxAmount)), dec(0));
    const lineTotalSum = items.reduce((acc, i) => acc.plus(dec(i.lineTotal)), dec(0));

    subtotalAmount = subtotalAmount ?? lineSubSum.toFixed(4);
    taxAmount = taxAmount ?? lineTaxSum.toFixed(4);
    totalAmount = totalAmount ?? lineTotalSum.toFixed(4);
  }

  const confidence = buildConfidence({
    supplierInvoiceNumber,
    supplierGstin,
    invoiceDate,
    dueDate,
    subtotalAmount,
    taxAmount,
    totalAmount,
    items,
    isJson: true,
  });

  return {
    fileName,
    format: "JSON",
    supplierInvoiceNumber,
    supplierGstin,
    poNumber,
    invoiceDate,
    dueDate,
    currency,
    subtotalAmount,
    taxAmount,
    totalAmount,
    items,
    confidence,
    sanitizedText,
  };
}

function parseLineItemsFromText(lines: string[]): OcrExtractedLineItem[] {
  const items: OcrExtractedLineItem[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    // Skip obvious header/summary lines
    if (
      /^(?:invoice|bill|gstin|po\s*(?:no|number)|date|due\s*date|sub\s*total|subtotal|tax\s*amount|total|grand\s*total|description|sl\.?\s*no|sr\.?\s*no|#\s*\|)/i.test(
        trimmed
      )
    ) {
      continue;
    }

    // Pattern 1: Pipe-separated: [idx |] Description | Qty | UnitPrice [| TaxRate%] [| LineTotal]
    if (trimmed.includes("|")) {
      const parts = trimmed
        .split("|")
        .map((p) => p.trim())
        .filter((p) => p.length > 0);
      const startIdx = parts.length >= 4 && /^\d{1,3}\.?$/.test(parts[0]) ? 1 : 0;
      const cols = parts.slice(startIdx);
      if (cols.length >= 3) {
        const description = sanitizeFieldString(cols[0], 250);
        const quantity = parsePositiveNumberToken(cols[1]);
        const unitPrice = parseAmountToken(cols[2]);
        if (description && quantity && unitPrice) {
          const taxRate = (cols[3] ? parsePositiveNumberToken(cols[3]) : null) ?? "18.0000";
          const calc = calcLineTax(quantity, unitPrice, taxRate);
          const explicitTotal = cols[4] ? parseAmountToken(cols[4]) : null;
          items.push({
            description,
            quantity,
            unitPrice,
            taxRate,
            taxAmount: calc.taxAmount,
            lineTotal: explicitTotal ?? calc.lineTotal,
          });
          continue;
        }
      }
    }

    // Pattern 2: Qty x UnitPrice format e.g. "Widget Pro - Qty: 10 x 500.00 @ 18% GST"
    const qtyPriceMatch = trimmed.match(
      /^(?:\d+[.)]\s*)?(.+?)\s*[-–:]?\s*(?:qty\s*[:=]?\s*)?(\d+(?:\.\d+)?)\s*(?:units?|pcs?|nos?|kg|ea)?\s*(?:x|@|\*)\s*(?:₹|INR|Rs\.?|\$|USD)?\s*([\d,]+(?:\.\d+)?)(?:.*?(?:tax|gst|vat)\s*[:@]?\s*(\d+(?:\.\d+)?)\s*%)?/i
    );
    if (qtyPriceMatch) {
      const description = sanitizeFieldString(qtyPriceMatch[1], 250);
      const quantity = parsePositiveNumberToken(qtyPriceMatch[2]);
      const unitPrice = parseAmountToken(qtyPriceMatch[3]);
      if (description && quantity && unitPrice) {
        const taxRate =
          (qtyPriceMatch[4] ? parsePositiveNumberToken(qtyPriceMatch[4]) : null) ?? "18.0000";
        const calc = calcLineTax(quantity, unitPrice, taxRate);
        items.push({
          description,
          quantity,
          unitPrice,
          taxRate,
          taxAmount: calc.taxAmount,
          lineTotal: calc.lineTotal,
        });
        continue;
      }
    }

    // Pattern 3: CSV line: Description, Qty, UnitPrice, TaxRate
    if (trimmed.includes(",")) {
      const csvCols = trimmed.split(",").map((c) => c.trim());
      if (csvCols.length >= 3 && !/^\d+$/.test(csvCols[0])) {
        const description = sanitizeFieldString(csvCols[0], 250);
        const quantity = parsePositiveNumberToken(csvCols[1]);
        const unitPrice = parseAmountToken(csvCols[2]);
        if (description && quantity && unitPrice) {
          const taxRate =
            (csvCols[3] ? parsePositiveNumberToken(csvCols[3]) : null) ?? "18.0000";
          const calc = calcLineTax(quantity, unitPrice, taxRate);
          items.push({
            description,
            quantity,
            unitPrice,
            taxRate,
            taxAmount: calc.taxAmount,
            lineTotal: calc.lineTotal,
          });
          continue;
        }
      }
    }
  }

  return items;
}

/**
 * Deterministic Structured Invoice OCR Extractor.
 * Parses raw text, JSON, or uploaded file buffer into structured invoice fields and line items
 * with XSS sanitization and deterministic confidence scoring.
 */
export function extractInvoiceFromContent(
  rawInput: string | Buffer,
  fileName?: string
): OcrExtractedInvoiceResult {
  const safeFileName = fileName ? sanitizeFieldString(fileName, 180) || null : null;
  const decoded = decodeRawInput(rawInput, safeFileName ?? undefined);
  const sanitizedText = sanitizeInvoiceText(decoded);

  // Attempt JSON extraction first
  const jsonResult = tryParseJsonInvoice(sanitizedText, safeFileName);
  if (jsonResult) {
    return jsonResult;
  }

  const lines = sanitizedText.split("\n");
  const currency = detectCurrency(sanitizedText);

  // Supplier Invoice Number
  const invNumMatch = sanitizedText.match(
    /(?:supplier\s+)?(?:invoice\s*(?:no\.?|number|#)|inv\s*(?:no\.?|#)|bill\s*(?:no\.?|number))\s*[:\-]?\s*([A-Z0-9][A-Z0-9\-\/]{2,45})/i
  );
  const supplierInvoiceNumber = invNumMatch
    ? sanitizeFieldString(invNumMatch[1], 80).toUpperCase()
    : null;

  // PO Number (if referenced)
  const poMatch = sanitizedText.match(
    /(?:purchase\s*order|p\.?o\.?)\s*(?:no\.?|number|#)?\s*[:\-]?\s*(PO-[A-Z0-9\-]+|[A-Z0-9\-]{4,35})/i
  );
  const poNumber = poMatch ? sanitizeFieldString(poMatch[1], 80).toUpperCase() : null;

  // 15-char GSTIN
  const gstinMatch = sanitizedText.match(GSTIN_REGEX);
  const supplierGstin = gstinMatch ? gstinMatch[1].toUpperCase() : null;

  // Invoice Date & Due Date
  const invDateLineMatch = sanitizedText.match(
    /(?:invoice\s*date|bill\s*date|dated)\s*[:\-]?\s*([^\n,;]{6,32})/i
  );
  const fallbackDateMatch = sanitizedText.match(
    /(?:^|\n)\s*date\s*[:\-]?\s*([^\n,;]{6,32})/i
  );
  const invoiceDate =
    normalizeDateString(invDateLineMatch?.[1]) ?? normalizeDateString(fallbackDateMatch?.[1]);

  const dueDateMatch = sanitizedText.match(
    /(?:due\s*date|payment\s*due|pay\s*by)\s*[:\-]?\s*([^\n,;]{6,32})/i
  );
  const dueDate = normalizeDateString(dueDateMatch?.[1]);

  // Monetary totals
  const subtotalMatch = sanitizedText.match(
    /(?:sub\s*-?\s*total|taxable\s*(?:amount|value)|net\s*amount)\s*[:\-]?\s*(?:₹|INR|Rs\.?|\$|USD|EUR|€|£|GBP)?\s*([\d,]+(?:\.\d{1,4})?)/i
  );
  let subtotalAmount = parseAmountToken(subtotalMatch?.[1]);

  const taxMatch = sanitizedText.match(
    /(?:total\s*tax|tax\s*amount|total\s*gst|igst|gst\s*amount|vat)\s*[:\-]?\s*(?:₹|INR|Rs\.?|\$|USD|EUR|€|£|GBP)?\s*([\d,]+(?:\.\d{1,4})?)/i
  );
  let taxAmount = parseAmountToken(taxMatch?.[1]);

  if (!taxAmount) {
    const cgstMatch = sanitizedText.match(
      /cgst(?:\s*@?\s*\d+(?:\.\d+)?%?)?\s*[:\-]?\s*(?:₹|INR|Rs\.?)?\s*([\d,]+(?:\.\d{1,4})?)/i
    );
    const sgstMatch = sanitizedText.match(
      /sgst(?:\s*@?\s*\d+(?:\.\d+)?%?)?\s*[:\-]?\s*(?:₹|INR|Rs\.?)?\s*([\d,]+(?:\.\d{1,4})?)/i
    );
    const cgst = parseAmountToken(cgstMatch?.[1]);
    const sgst = parseAmountToken(sgstMatch?.[1]);
    if (cgst || sgst) {
      taxAmount = dec(cgst ?? 0).plus(dec(sgst ?? 0)).toFixed(4);
    }
  }

  const totalMatch = sanitizedText.match(
    /(?:grand\s*total|invoice\s*total|total\s*(?:amount|payable|due)|amount\s*due)\s*[:\-]?\s*(?:₹|INR|Rs\.?|\$|USD|EUR|€|£|GBP)?\s*([\d,]+(?:\.\d{1,4})?)/i
  );
  let totalAmount = parseAmountToken(totalMatch?.[1]);

  // Line items
  const items = parseLineItemsFromText(lines);

  if (items.length > 0) {
    const lineSubSum = items.reduce(
      (acc, i) => acc.plus(dec(i.quantity).times(dec(i.unitPrice))),
      dec(0)
    );
    const lineTaxSum = items.reduce((acc, i) => acc.plus(dec(i.taxAmount)), dec(0));
    const lineTotalSum = items.reduce((acc, i) => acc.plus(dec(i.lineTotal)), dec(0));

    subtotalAmount = subtotalAmount ?? lineSubSum.toFixed(4);
    taxAmount = taxAmount ?? lineTaxSum.toFixed(4);
    totalAmount = totalAmount ?? lineTotalSum.toFixed(4);
  } else if (subtotalAmount && taxAmount && !totalAmount) {
    totalAmount = dec(subtotalAmount).plus(dec(taxAmount)).toFixed(4);
  } else if (totalAmount && taxAmount && !subtotalAmount) {
    const sub = dec(totalAmount).minus(dec(taxAmount));
    if (sub.gte(0)) subtotalAmount = sub.toFixed(4);
  }

  const confidence = buildConfidence({
    supplierInvoiceNumber,
    supplierGstin,
    invoiceDate,
    dueDate,
    subtotalAmount,
    taxAmount,
    totalAmount,
    items,
    isJson: false,
  });

  return {
    fileName: safeFileName,
    format: "TEXT",
    supplierInvoiceNumber,
    supplierGstin,
    poNumber,
    invoiceDate,
    dueDate,
    currency,
    subtotalAmount,
    taxAmount,
    totalAmount,
    items,
    confidence,
    sanitizedText,
  };
}
