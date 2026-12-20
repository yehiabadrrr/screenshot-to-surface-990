import { describe, expect, it } from "vitest";
import { compactEgp, egp, formatMoney, formatNumber, formatPercent, payFormula } from "./format";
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

describe("payFormula (presentation of the database's figures)", () => {
  const t = (k: string, v?: Record<string, string | number>) =>
    Object.entries(v ?? {}).reduce((s, [a, b]) => s.replace(`{${a}}`, String(b)), k);
  const base = {
    payAmount: null,
    payPercent: null,
    collections: 0,
    sessionsHeld: 0,
    presentStudents: 0,
  };
  it("shows the line from the spec", () => {
    expect(
      payFormula(
        { ...base, payKind: "percentage", payPercent: 40, collections: 1240000, base: 496000 },
        "ar",
        t,
      ),
    ).toBe("40% × 12,400 = 4,960 ج.م");
  });
  it("shows each rule with piastres where there are any", () => {
    expect(
      payFormula(
        { ...base, payKind: "per_session", payAmount: 15000, sessionsHeld: 8, base: 120000 },
        "en",
        t,
      ),
    ).toBe("150 × \u20668 sessions\u2069 = EGP 1,200");
    expect(
      payFormula(
        {
          ...base,
          payKind: "per_present_student",
          payAmount: 2550,
          presentStudents: 3,
          base: 7650,
        },
        "en",
        t,
      ),
    ).toBe("25.50 × \u20663 present\u2069 = EGP 76.50");
    expect(
      payFormula({ ...base, payKind: "fixed_monthly", payAmount: 900000, base: 900000 }, "en", t),
    ).toBe("\u2066Fixed monthly\u2069 = EGP 9,000");
    expect(
      payFormula(
        {
          ...base,
          payKind: "room_rent",
          payAmount: 30000,
          collections: 200000,
          sessionsHeld: 8,
          base: -40000,
        },
        "en",
        t,
      ),
    ).toBe("2,000 − 300 × \u20668 sessions\u2069 = −EGP 400");
    expect(payFormula({ ...base, payKind: null, base: 0 }, "en", t)).toBe(
      "\u2066No pay rule\u2069 = EGP 0",
    );
  });
});
