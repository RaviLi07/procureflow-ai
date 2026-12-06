import Decimal from "decimal.js";

Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });

export type DecimalInput = string | number | Decimal;

export function dec(value: DecimalInput | null | undefined): Decimal {
  if (value === null || value === undefined || value === "") {
    return new Decimal(0);
  }
  return new Decimal(value);
}

export function money(value: DecimalInput | null | undefined): string {
  return dec(value).toFixed(4);
}

export function money2(value: DecimalInput | null | undefined): string {
  return dec(value).toFixed(2);
}

export function qty(value: DecimalInput | null | undefined): string {
  return dec(value).toFixed(4);
}

export function addMoney(a: DecimalInput, b: DecimalInput): string {
  return dec(a).plus(dec(b)).toFixed(4);
}

export function subMoney(a: DecimalInput, b: DecimalInput): string {
  return dec(a).minus(dec(b)).toFixed(4);
}

export function mulMoney(a: DecimalInput, b: DecimalInput): string {
  return dec(a).times(dec(b)).toFixed(4);
}

export function calcLineTax(quantity: DecimalInput, unitPrice: DecimalInput, taxRatePct: DecimalInput): {
  subtotal: string;
  taxAmount: string;
  lineTotal: string;
} {
  const subtotal = dec(quantity).times(dec(unitPrice));
  const taxAmount = subtotal.times(dec(taxRatePct)).dividedBy(100);
  const lineTotal = subtotal.plus(taxAmount);
  return {
    subtotal: subtotal.toFixed(4),
    taxAmount: taxAmount.toFixed(4),
    lineTotal: lineTotal.toFixed(4),
  };
}

export function sumMoney(values: DecimalInput[]): string {
  return values.reduce<Decimal>((acc, v) => acc.plus(dec(v)), new Decimal(0)).toFixed(4);
}

export function cmpDecimal(a: DecimalInput, b: DecimalInput): -1 | 0 | 1 {
  return dec(a).comparedTo(dec(b)) as -1 | 0 | 1;
}
