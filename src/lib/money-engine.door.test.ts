import { describe, expect, it } from "vitest";
import { doorStatus, type BillingRule } from "./money-engine";

const perSession: BillingRule = { kind: "per_session", rate: 10000, chargeNoShow: false };
const monthly: BillingRule = { kind: "monthly", fee: 40000 };
const pack: BillingRule = { kind: "package", sessions: 8, price: 80000, countNoShow: true };
const term: BillingRule = { kind: "term", price: 300000, installments: 3 };

describe("door status: per session (never paid until the session is approved)", () => {
  it("suggests the session price when nothing is owed", () => {
    expect(
      doorStatus({ rule: perSession, balance: 0, packageLeft: 0, enrolledHere: true }),
    ).toMatchObject({
      kind: "due",
      today: 10000,
      suggested: 10000,
      owedBefore: 0,
      credit: 0,
    });
  });
  it("still suggests the session price with prepaid credit, and shows the credit beside it", () => {
    expect(
      doorStatus({ rule: perSession, balance: -25000, packageLeft: 0, enrolledHere: true }),
    ).toMatchObject({ kind: "due", suggested: 10000, credit: 25000 });
  });
  it("is overdue with arrears: how many sessions and how much, all suggested", () => {
    expect(
      doorStatus({ rule: perSession, balance: 25000, packageLeft: 0, enrolledHere: true }),
    ).toMatchObject({
      kind: "overdue",
      owedBefore: 25000,
      periods: 3,
      suggested: 35000,
    });
  });
});

describe("door status: monthly", () => {
  it("is paid when nothing is owed (the month is already invoiced and paid)", () => {
    expect(
      doorStatus({ rule: monthly, balance: 0, packageLeft: 0, enrolledHere: true }),
    ).toMatchObject({
      kind: "paid",
      suggested: 0,
    });
    expect(
      doorStatus({ rule: monthly, balance: -5000, packageLeft: 0, enrolledHere: true }),
    ).toMatchObject({
      kind: "paid",
      credit: 5000,
    });
  });
  it("is due when only this month's fee is owed, pre-filled", () => {
    expect(
      doorStatus({ rule: monthly, balance: 40000, packageLeft: 0, enrolledHere: true }),
    ).toMatchObject({
      kind: "due",
      suggested: 40000,
    });
    expect(
      doorStatus({ rule: monthly, balance: 15000, packageLeft: 0, enrolledHere: true }),
    ).toMatchObject({
      kind: "due",
      suggested: 15000,
    });
  });
  it("is overdue when more than a month is owed, with the number of months", () => {
    expect(
      doorStatus({ rule: monthly, balance: 90000, packageLeft: 0, enrolledHere: true }),
    ).toMatchObject({
      kind: "overdue",
      periods: 3,
      suggested: 90000,
    });
  });
});

describe("door status: package", () => {
  it("is paid with sessions left and nothing owed", () => {
    expect(
      doorStatus({ rule: pack, balance: 0, packageLeft: 3, enrolledHere: true }),
    ).toMatchObject({
      kind: "paid",
      today: 0,
    });
  });
  it("charges the per-session price when the package is used up", () => {
    expect(
      doorStatus({ rule: pack, balance: 0, packageLeft: 0, enrolledHere: true }),
    ).toMatchObject({
      kind: "due",
      today: 10000,
      suggested: 10000,
    });
  });
  it("is due when the package bought is unpaid, overdue past one package price", () => {
    expect(
      doorStatus({ rule: pack, balance: 80000, packageLeft: 8, enrolledHere: true }).kind,
    ).toBe("due");
    expect(
      doorStatus({ rule: pack, balance: 120000, packageLeft: 2, enrolledHere: true }),
    ).toMatchObject({
      kind: "overdue",
      suggested: 120000,
    });
  });
});

describe("door status: term fee", () => {
  it("is paid, due for one installment, overdue for more", () => {
    expect(doorStatus({ rule: term, balance: 0, packageLeft: 0, enrolledHere: true }).kind).toBe(
      "paid",
    );
    expect(
      doorStatus({ rule: term, balance: 100000, packageLeft: 0, enrolledHere: true }),
    ).toMatchObject({
      kind: "due",
      suggested: 100000,
    });
    expect(
      doorStatus({ rule: term, balance: 200000, packageLeft: 0, enrolledHere: true }),
    ).toMatchObject({
      kind: "overdue",
      periods: 2,
      suggested: 200000,
    });
  });
});

describe("door status: not in this group", () => {
  it("offers a make-up billed by the student's own class rule", () => {
    expect(
      doorStatus({ rule: perSession, balance: 0, packageLeft: 0, enrolledHere: false }),
    ).toMatchObject({ kind: "makeup", suggested: 10000 });
  });
  it("offers to enroll when the student has no active class at all", () => {
    expect(
      doorStatus({ rule: null, balance: 0, packageLeft: 0, enrolledHere: false }),
    ).toMatchObject({
      kind: "not_enrolled",
      suggested: 0,
    });
  });
});
