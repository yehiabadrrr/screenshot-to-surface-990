import { describe, expect, it } from "vitest";
import { buildIndex, foldArabic, searchStudents, type DoorStudent } from "./search";

const S = (
  over: Partial<DoorStudent> & Pick<DoorStudent, "id" | "code" | "name">,
): DoorStudent => ({
  phone: "01000000000",
  parentPhone: null,
  ...over,
});

const roster: DoorStudent[] = [
  S({
    id: "1",
    code: "S-1001",
    name: "أحمد محمود علي",
    phone: "01012345678",
    parentPhone: "01198765432",
  }),
  S({ id: "2", code: "S-1002", name: "فاطمة الزهراء حسن", phone: "01055554321" }),
  S({ id: "3", code: "S-1234", name: "مصطفى إبراهيم", phone: "01277771234" }),
  S({
    id: "4",
    code: "S-2001",
    name: "هدى عيسى",
    phone: "01500002001",
    parentPhone: "01012340099",
  }),
  S({ id: "5", code: "S-2002", name: "Omar Hassan", phone: "01011112222" }),
];
const index = buildIndex(roster);
const ids = (q: string) => searchStudents(index, q).map((s) => s.id);

describe("foldArabic", () => {
  it("ignores hamza forms, taa marbuta, alif maqsura, diacritics and tatweel", () => {
    expect(foldArabic("أحمد")).toBe(foldArabic("احمد"));
    expect(foldArabic("إبراهيم")).toBe(foldArabic("ابراهيم"));
    expect(foldArabic("آمال")).toBe(foldArabic("امال"));
    expect(foldArabic("فاطمة")).toBe(foldArabic("فاطمه"));
    expect(foldArabic("هدى")).toBe(foldArabic("هدي"));
    expect(foldArabic("مُحَمَّد")).toBe(foldArabic("محمد"));
    expect(foldArabic("محـــمد")).toBe(foldArabic("محمد"));
  });
  it("turns Arabic-Indic digits into ASCII and lowercases Latin", () => {
    expect(foldArabic("٠١٢٣٤٥٦٧٨٩")).toBe("0123456789");
    expect(foldArabic("OMAR")).toBe("omar");
  });
});

describe("searchStudents", () => {
  it("finds a scanned or typed student code first, with or without the S- and in Arabic digits", () => {
    expect(ids("S-1234")[0]).toBe("3");
    expect(ids("s1234")[0]).toBe("3");
    expect(ids("1234")[0]).toBe("3");
    expect(ids("س-١٢٣٤")[0]).toBe("3");
    expect(ids("١٠٠١")[0]).toBe("1");
  });
  it("finds the last 3 or 4 digits of the student's or the parent's phone", () => {
    expect(ids("4321")).toContain("2");
    expect(ids("432")).toContain("1"); // parent 01198765432
    expect(ids("0099")).toEqual(["4"]); // parent 01012340099
    expect(ids("٥٦٧٨")).toContain("1");
  });
  it("needs at least 3 digits for a phone match", () => {
    expect(ids("78")).toEqual([]);
  });
  it("finds names from a few letters, any spelling variant, any word order", () => {
    expect(ids("احمد")).toEqual(["1"]);
    expect(ids("فاطمه")).toEqual(["2"]);
    expect(ids("ابراهيم مصطفي")).toEqual(["3"]);
    expect(ids("هدي")).toEqual(["4"]);
    expect(ids("حس")).toEqual(["2"]);
    expect(ids("has")).toEqual(["5"]);
    expect(ids("oma")).toEqual(["5"]);
  });
  it("returns nothing for an empty query and caps the list", () => {
    expect(ids("  ")).toEqual([]);
    const many = buildIndex(
      Array.from({ length: 50 }, (_, i) =>
        S({ id: `m${i}`, code: `S-${3000 + i}`, name: `طالب ${i}` }),
      ),
    );
    expect(searchStudents(many, "طالب", 8)).toHaveLength(8);
  });
});

describe("speed", () => {
  it("answers in well under 200 ms on a center with 2,000 students", () => {
    const first = ["أحمد", "محمد", "فاطمة", "مريم", "يوسف", "هدى", "عمر", "سلمى", "مصطفى", "نور"];
    const last = ["علي", "حسن", "إبراهيم", "عيسى", "السيد", "منصور", "شاكر", "رضا", "صبري", "عادل"];
    const big = Array.from({ length: 2000 }, (_, i) =>
      S({
        id: `b${i}`,
        code: `S-${1001 + i}`,
        name: `${first[i % 10]} ${last[Math.floor(i / 10) % 10]} ${first[(i * 7) % 10]}`,
        phone: `010${String(10000000 + i * 37).slice(-8)}`,
        parentPhone: `011${String(20000000 + i * 53).slice(-8)}`,
      }),
    );
    const t0 = performance.now();
    const idx = buildIndex(big);
    const built = performance.now() - t0;
    const queries = ["احمد", "فاطمه عيسي", "1500", "S-2999", "٤٤٤", "مص", "يوسف ابراهيم"];
    const t1 = performance.now();
    for (let k = 0; k < 10; k++) for (const q of queries) searchStudents(idx, q);
    const perQuery = (performance.now() - t1) / (10 * queries.length);
    expect(built).toBeLessThan(200);
    expect(perQuery).toBeLessThan(20);
  });
});
