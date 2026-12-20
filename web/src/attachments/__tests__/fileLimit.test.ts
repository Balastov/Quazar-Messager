import { describe, expect, it } from "vitest";
import { fileTooLargeText, maxFileBytes, maxFileMb } from "../file";
import { screenQuality } from "../../calls/screenCapture";

describe("Quazar Premium limits on the client", () => {
  it("one file is up to 50 MB without Premium and 500 MB with it", () => {
    expect(maxFileBytes(false)).toBe(50 * 1024 * 1024);
    expect(maxFileMb(true)).toBe(500);
    expect(fileTooLargeText(false, "a.zip")).toBe("«a.zip» больше 50 МБ — такой не отправить. С Quazar Premium — до 500 МБ.");
    expect(fileTooLargeText(true)).toBe("Файл больше 500 МБ — такой не отправить.");
  });

  it("screen share: 1440p at 60 fps only in the Premium mode", () => {
    expect(screenQuality("ultra")).toMatchObject({ width: 2560, height: 1440, fps: 60 });
    expect(screenQuality("motion").fps).toBe(30);
    expect(screenQuality("detail").fps).toBe(15);
  });
});
