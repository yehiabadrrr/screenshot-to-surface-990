import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { parsePhone } from "@/lib/phone";
import { payModelForPreset, ruleForPreset } from "./presets";
import { CHECKLIST } from "./checklist";
import { homeFor, canOpen } from "@/lib/access";
import { splitSubjects, joinSubjects } from "@/lib/catalog/model";
import { ruleIsValid } from "@/components/app/rule-editor";
import { TeacherDialog } from "@/components/app/teacher-dialog";
import { ClassDialog } from "@/components/app/class-dialog";
import { CenterProvider } from "@/lib/center-context";
import { LOCAL_DEMO_CENTER } from "@/lib/demo-mode";
import type { MyCenter } from "@/lib/api/centers";

describe("phone fields", () => {
  it.each([
    ["", null],
    ["   ", null],
    ["٠١٠١٢٣٤٥٦٧٨", "01012345678"],
    ["+20 11 1234 5678", "01112345678"],
    ["0101234567", false],
    ["01312345678", false],
    ["abc", false],
  ] as const)("%j → %j", (input, want) => expect(parsePhone(input)).toBe(want));
});

describe("setup presets", () => {
  it("pick the model of new classes and leave the price to fill in", () => {
    expect(ruleForPreset("per_session")).toEqual({
      kind: "per_session",
      rate: 0,
      chargeNoShow: false,
    });
    expect(ruleForPreset("term")).toEqual({ kind: "term", price: 0, installments: 3 });
    expect(ruleForPreset("package")).toMatchObject({ kind: "package", price: 0 });
    expect(ruleForPreset(null)).toEqual({ kind: "monthly", fee: 0 });
    for (const p of ["per_session", "monthly", "package", "term"] as const)
      expect(ruleIsValid(ruleForPreset(p))).toBe(false);
  });
  it("pick the pay model of new teachers", () => {
    expect(payModelForPreset("percentage")).toBe("percentage");
    expect(payModelForPreset("per_present_student")).toBe("per_student");
    expect(payModelForPreset("per_session")).toBe("per_session");
    expect(payModelForPreset("room_rent")).toBe("room_rent");
    expect(payModelForPreset(null)).toBe("percentage");
  });
  it("validates term fees", () => {
    expect(ruleIsValid({ kind: "term", price: 300000, installments: 3 })).toBe(true);
    expect(ruleIsValid({ kind: "term", price: 300000, installments: 13 })).toBe(false);
    expect(ruleIsValid({ kind: "term", price: 300000, installments: 0 })).toBe(false);
  });
});

describe("teacher subjects", () => {
  it("are one text separated by Arabic or Latin commas", () => {
    expect(splitSubjects("فيزيا، كيميا, Math ,")).toEqual(["فيزيا", "كيميا", "Math"]);
    expect(joinSubjects(["Math", " Physics ", "Math", ""])).toBe("Math، Physics");
  });
});

describe("first-day checklist", () => {
  it("names the three first-day steps the prompt asks for", () => {
    const owner = CHECKLIST.owner.map((s) => s.label);
    for (const label of [
      "Add your first class",
      "Check in your first student",
      "Take your first payment",
    ])
      expect(owner).toContain(label);
    expect(CHECKLIST.front_desk.map((s) => s.done)).toEqual([
      "has_student",
      "has_attendance",
      "has_payment",
    ]);
  });
  it("only links each role to screens it can open (or the setup wizard)", () => {
    for (const [role, steps] of Object.entries(CHECKLIST) as [
      keyof typeof CHECKLIST,
      (typeof CHECKLIST)["owner"],
    ][])
      for (const s of steps) expect(s.to === "/setup" || canOpen(role, s.to)).toBe(true);
    for (const role of ["owner", "accountant", "front_desk", "teacher", "assistant"] as const)
      expect(CHECKLIST[role].length).toBeGreaterThan(0);
    expect(homeFor("teacher")).toBe("/attendance");
  });
});

const center: MyCenter = {
  ...LOCAL_DEMO_CENTER,
  center: {
    ...LOCAL_DEMO_CENTER.center,
    is_demo: false,
    preset_pay: "room_rent",
    preset_billing: "term",
  },
  branches: [{ id: "b0000000-0000-4000-8000-000000000001", name: "Main" }],
};
function wrap(children: ReactNode) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <CenterProvider centers={[center]} user={{ id: "u", email: "", name: "Owner" }}>
        {children}
      </CenterProvider>
    </QueryClientProvider>
  );
}

describe("forms ask for required fields only", () => {
  it("teacher: name and pay rule, from the center's preset; phone and subjects collapsed", () => {
    render(wrap(<TeacherDialog open onOpenChange={() => undefined} />));
    expect(screen.getByLabelText("Full name")).toBeTruthy();
    expect(screen.getByLabelText("Rent per session (EGP)")).toBeTruthy();
    expect(screen.queryByLabelText("Mobile number")).toBeNull();
    fireEvent.click(screen.getByText("More details"));
    expect(screen.getByLabelText("Mobile number")).toBeTruthy();
  });
  it("teacher: refuses a phone number that is not an Egyptian mobile", () => {
    render(wrap(<TeacherDialog open onOpenChange={() => undefined} />));
    fireEvent.change(screen.getByLabelText("Full name"), { target: { value: "Mona Adel" } });
    fireEvent.change(screen.getByLabelText("Rent per session (EGP)"), { target: { value: "50" } });
    fireEvent.click(screen.getByText("More details"));
    fireEvent.change(screen.getByLabelText("Mobile number"), { target: { value: "0123" } });
    fireEvent.click(screen.getByRole("button", { name: "Add teacher" }));
    expect(screen.getByText("Enter an Egyptian mobile number (01xxxxxxxxx).")).toBeTruthy();
  });
  it("class: name and price; the single branch is chosen; schedule and teacher collapsed", () => {
    render(wrap(<ClassDialog open onOpenChange={() => undefined} teachers={[]} />));
    expect(screen.getByLabelText("Class name")).toBeTruthy();
    expect(screen.getByLabelText("Term fee (EGP)")).toBeTruthy();
    expect(screen.queryByLabelText("Branch")).toBeNull();
    expect(screen.queryByLabelText("Start time")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Create class" }));
    expect(screen.getByText("Enter the class name.")).toBeTruthy();
    expect(screen.getByText("Enter the price.")).toBeTruthy();
  });
});
