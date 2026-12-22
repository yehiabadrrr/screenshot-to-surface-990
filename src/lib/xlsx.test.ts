import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { xlsxBytes, xlsxFiles } from "./xlsx";

describe("xlsx writer", () => {
  const sheet = {
    name: "تقرير نوفمبر",
    rtl: true,
    widths: [20, 14],
    rows: [
      [
        { text: "الفرع", bold: true },
        { text: "المحصل", bold: true },
      ],
      ["مدينة نصر <&>", { number: 1234.5, money: true }],
      [
        { text: "الإجمالي", bold: true },
        { number: -40, money: true, bold: true },
      ],
      [null, 7],
    ],
  };
  it("writes a right-to-left sheet with escaped text, money formats and bold totals", () => {
    const x = xlsxFiles(sheet)["xl/worksheets/sheet1.xml"]!;
    expect(x).toContain('rightToLeft="1"');
    expect(x).toContain("مدينة نصر &lt;&amp;&gt;");
    expect(x).toContain('<c r="B2" s="2"><v>1234.5</v></c>');
    expect(x).toContain('<c r="B3" s="3"><v>-40</v></c>');
    expect(x).toContain('<c r="B4"><v>7</v></c>');
    expect(x).not.toContain('r="A4"');
    expect(xlsxFiles({ ...sheet, rtl: false })["xl/worksheets/sheet1.xml"]).not.toContain(
      "rightToLeft",
    );
  });
  it("zips a workbook Excel can open (every part present and well-formed)", async () => {
    const files = unzipSync(await xlsxBytes(sheet));
    expect(Object.keys(files).sort()).toEqual(
      [
        "[Content_Types].xml",
        "_rels/.rels",
        "xl/_rels/workbook.xml.rels",
        "xl/styles.xml",
        "xl/workbook.xml",
        "xl/worksheets/sheet1.xml",
      ].sort(),
    );
    for (const [path, bytes] of Object.entries(files)) {
      const doc = new DOMParser().parseFromString(strFromU8(bytes), "application/xml");
      expect(doc.getElementsByTagName("parsererror"), path).toHaveLength(0);
    }
    expect(strFromU8(files["xl/workbook.xml"]!)).toContain('name="تقرير نوفمبر"');
  });
});
