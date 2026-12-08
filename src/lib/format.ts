export function formatCurrency(amount: string | number, currency = "INR"): string {
  const num = typeof amount === "string" ? Number(amount) : amount;
  if (!Number.isFinite(num)) return `${currency} 0.00`;
  try {
    return new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en-US", {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(num);
  } catch {
    return `${currency} ${num.toFixed(2)}`;
  }
}

function trimCompactDecimals(value: number): string {
  return value.toFixed(2).replace(/\.?0+$/, "");
}

function getCurrencySymbol(currency: string): string {
  if (currency.toUpperCase() === "INR") return "₹";
  try {
    const parts = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
    }).formatToParts(0);
    return parts.find((p) => p.type === "currency")?.value ?? `${currency} `;
  } catch {
    return `${currency} `;
  }
}

/**
 * Formats large monetary figures cleanly for KPI cards:
 * - INR: Lakhs (L) for >= 1,00,000 and Crores (Cr) for >= 1,00,00,000
 * - Other currencies: K / M / B
 */
export function formatCompactCurrency(amount: string | number, currency = "INR"): string {
  const num = typeof amount === "string" ? Number(amount) : amount;
  if (!Number.isFinite(num)) return formatCurrency(0, currency);

  const abs = Math.abs(num);
  const sign = num < 0 ? "-" : "";
  const upper = currency.toUpperCase();
  const symbol = getCurrencySymbol(upper);

  if (upper === "INR") {
    if (abs >= 10_000_000) {
      return `${sign}${symbol}${trimCompactDecimals(abs / 10_000_000)} Cr`;
    }
    if (abs >= 100_000) {
      return `${sign}${symbol}${trimCompactDecimals(abs / 100_000)} L`;
    }
    return formatCurrency(num, currency);
  }

  if (abs >= 1_000_000_000) {
    return `${sign}${symbol}${trimCompactDecimals(abs / 1_000_000_000)} B`;
  }
  if (abs >= 1_000_000) {
    return `${sign}${symbol}${trimCompactDecimals(abs / 1_000_000)} M`;
  }
  if (abs >= 100_000) {
    return `${sign}${symbol}${trimCompactDecimals(abs / 1_000)} K`;
  }
  return formatCurrency(num, currency);
}

export function formatCompactNumber(value: string | number): string {
  const num = typeof value === "string" ? Number(value) : value;
  if (!Number.isFinite(num)) return "0";
  const abs = Math.abs(num);
  const sign = num < 0 ? "-" : "";
  if (abs >= 10_000_000) {
    return `${sign}${trimCompactDecimals(abs / 10_000_000)} Cr`;
  }
  if (abs >= 100_000) {
    return `${sign}${trimCompactDecimals(abs / 100_000)} L`;
  }
  return num.toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

export function formatDate(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const d = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(d.getTime())) return "—";
  return d.toISOString().slice(0, 10);
}

export function formatDateTime(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const d = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(d.getTime())) return "—";
  return d.toISOString().replace("T", " ").slice(0, 16) + " UTC";
}
