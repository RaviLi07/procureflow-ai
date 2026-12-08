import { describe, expect, it } from "vitest";
import { formatCompactCurrency, formatCompactNumber, formatCurrency } from "@/lib/format";

describe("Currency and compact Lakhs/Crores formatting", () => {
  it("formats INR values >= 1 Lakh in L and >= 1 Crore in Cr", () => {
    expect(formatCompactCurrency(7500000, "INR")).toBe("₹75 L");
    expect(formatCompactCurrency("7550000.0000", "INR")).toBe("₹75.5 L");
    expect(formatCompactCurrency(12500000, "INR")).toBe("₹1.25 Cr");
    expect(formatCompactCurrency(10000000, "INR")).toBe("₹1 Cr");
    expect(formatCompactCurrency(-250000, "INR")).toBe("-₹2.5 L");
  });

  it("keeps INR values below 1 Lakh in exact currency format", () => {
    expect(formatCompactCurrency(45000, "INR")).toBe(formatCurrency(45000, "INR"));
    expect(formatCompactCurrency(0, "INR")).toBe(formatCurrency(0, "INR"));
  });

  it("formats non-INR high volumes in K/M/B and plain numbers in L/Cr", () => {
    expect(formatCompactCurrency(2500000, "USD")).toBe("$2.5 M");
    expect(formatCompactNumber(500000)).toBe("5 L");
    expect(formatCompactNumber(32500000)).toBe("3.25 Cr");
    expect(formatCompactNumber(1250)).toBe("1,250");
  });
});
