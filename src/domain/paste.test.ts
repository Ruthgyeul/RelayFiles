import { describe, expect, it } from "vitest";
import { hasOwnName, pastedFileName, pasteStamp } from "./paste";

const at = new Date(2026, 11, 8, 9, 5, 3);

describe("pasteStamp", () => {
  it("writes the local time without colons", () => {
    expect(pasteStamp(at)).toBe("2026-12-08 09.05.03");
  });
});

describe("hasOwnName", () => {
  it("tells copied files from clipboard defaults", () => {
    expect(hasOwnName("holiday.jpg")).toBe(true);
    for (const name of ["image.png", "", "blob", "Image.JPG"]) expect(hasOwnName(name), name).toBe(false);
  });
});

describe("pastedFileName", () => {
  it("names clipboard images by the time of the paste", () => {
    expect(pastedFileName("image.png", "image/png", at)).toBe("Pasted image 2026-12-08 09.05.03.png");
    expect(pastedFileName("", "image/jpeg", at)).toBe("Pasted image 2026-12-08 09.05.03.jpg");
    expect(pastedFileName("blob", "text/plain", at)).toBe("Pasted file 2026-12-08 09.05.03.txt");
  });

  it("numbers several nameless files of one paste", () => {
    expect(pastedFileName("image.png", "image/png", at, 1)).toBe("Pasted image 2026-12-08 09.05.03 (2).png");
  });

  it("keeps the extension of an unknown type and the name of a real file", () => {
    expect(pastedFileName("image.heic", "", at)).toBe("Pasted file 2026-12-08 09.05.03.heic");
    expect(pastedFileName("report.pdf", "application/pdf", at)).toBe("report.pdf");
    expect(pastedFileName("image-1.png", "image/png", at)).toBe("image-1.png");
  });
});
