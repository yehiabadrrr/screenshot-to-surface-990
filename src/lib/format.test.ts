import { describe, expect, it } from "vitest";
import { compactEgp, egp, formatMoney, formatNumber, formatPercent } from "./format";
import { parsePounds, poundsText } from "./money";

// Money is integer piastres; these functions are the only place it becomes pounds.
describe("shared presentation formatters", () => {
  it("shows whole pounds without decimals", () => {
    expect(egp(125000)).toBe("EGP 1,250");
    expect(egp(18500000, "en")).toBe("EGP 185,000");
    expect(egp(0)).toBe("EGP 0");
  });
  it("uses Western digits and the Arabic currency label", () => {
    expect(formatMoney(125000, "ar")).toBe("1,250 ج.م");
    expect(formatNumber(1250, "ar")).toBe("1,250");
    expect(formatPercent(92.6, "ar")).toBe("92.6٪");
  });
  it("shows piastres with two decimals", () => {
    expect(formatMoney(125025)).toBe("EGP 1,250.25");
    expect(formatMoney(125050, "ar")).toBe("1,250.50 ج.م");
    expect(formatMoney(1)).toBe("EGP 0.01");
    expect(formatMoney(1025 + 2050)).toBe("EGP 30.75");
  });
  it("shows explicit signs without relying on colors", () => {
    expect(formatMoney(-125025)).toBe("−EGP 1,250.25");
    expect(formatMoney(125000, "en", true)).toBe("+EGP 1,250");
    expect(formatMoney(-125000, "ar", true)).toBe("−1,250 ج.م");
    expect(formatMoney(0, "en", true)).toBe("EGP 0");
  });
  it("compacts large amounts", () => {
    expect(compactEgp(1250000)).toBe("EGP 12.5k");
    expect(compactEgp(50000)).toBe("EGP 500");
  });
  it("retains English percentage output", () => {
    expect(formatPercent(92.6)).toBe("92.6%");
    expect(formatNumber(1250.25)).toBe("1,250.25");
  });
});

describe("form input conversion", () => {
  it("parses typed pounds into piastres without floating point", () => {
    expect(parsePounds("1250")).toBe(125000);
    expect(parsePounds("1,250.5")).toBe(125050);
    expect(parsePounds("0.07")).toBe(7);
    expect(parsePounds("19.999")).toBe(1999);
    expect(parsePounds("١٢٥٠")).toBe(125000);
    expect(parsePounds("")).toBe(0);
  });
  it("shows piastres as pounds in a field", () => {
    expect(poundsText(125000)).toBe("1250");
    expect(poundsText(125050)).toBe("1250.50");
    expect(poundsText(7)).toBe("0.07");
  });
});
