import { describe, expect, it } from "vitest";
import {
  foldDigits,
  fromE164,
  normalizeCode,
  normalizeEgyptianMobile,
  toE164,
  waLink,
} from "./phone";

describe("Egyptian mobile numbers", () => {
  it.each([
    ["01012345678", "01012345678"],
    ["0101 234 5678", "01012345678"],
    ["010-1234-5678", "01012345678"],
    ["٠١٠١٢٣٤٥٦٧٨", "01012345678"],
    ["۰۱۱۱۲۳۴۵۶۷۸", "01112345678"],
    ["+20 12 1234 5678", "01212345678"],
    ["00201512345678", "01512345678"],
    ["201012345678", "01012345678"],
    ["1012345678", "01012345678"],
    ["‎+٢٠ ١٠ ١٢٣٤ ٥٦٧٨", "01012345678"],
  ])("%s → %s", (input, want) => {
    expect(normalizeEgyptianMobile(input)).toBe(want);
  });

  it.each([
    "",
    "0101234567",
    "010123456789",
    "01312345678",
    "02 2345 6789",
    "+1 202 555 0100",
    "abc",
  ])("rejects %s", (input) => {
    expect(normalizeEgyptianMobile(input)).toBeNull();
  });

  it("converts to and from E.164", () => {
    expect(toE164("01012345678")).toBe("+201012345678");
    expect(fromE164("+201012345678")).toBe("01012345678");
    expect(fromE164("201012345678")).toBe("01012345678");
  });

  it("builds WhatsApp click-to-chat links", () => {
    expect(waLink("01012345678", "أهلاً https://x.test/invite/1")).toBe(
      "https://wa.me/201012345678?text=%D8%A3%D9%87%D9%84%D8%A7%D9%8B%20https%3A%2F%2Fx.test%2Finvite%2F1",
    );
    expect(waLink(null, "hi")).toBe("https://wa.me/?text=hi");
  });

  it("folds Arabic digits in codes", () => {
    expect(foldDigits("٠١٢٣٤٥٦٧٨٩")).toBe("0123456789");
    expect(normalizeCode(" ١٢٣ ٤٥٦ ")).toBe("123456");
  });
});
