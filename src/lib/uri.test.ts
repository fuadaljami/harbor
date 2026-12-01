import { describe, expect, it } from "vitest";
import { isNonFileUri } from "./uri";

describe("isNonFileUri", () => {
  it("detects URI and shell namespace targets", () => {
    expect(isNonFileUri("steam://rungameid/730")).toBe(true);
    expect(isNonFileUri("ms-settings:windowsupdate")).toBe(true);
    expect(isNonFileUri("shell:RecycleBinFolder")).toBe(true);
    expect(isNonFileUri("calculator:")).toBe(true);
    expect(isNonFileUri("mailto:test@example.com")).toBe(true);
    expect(isNonFileUri("https://example.com")).toBe(true);
  });

  it("keeps local drive, quoted, and UNC paths as file paths", () => {
    expect(isNonFileUri("C:\\Windows\\System32\\notepad.exe")).toBe(false);
    expect(isNonFileUri("D:/Games/Hades/Hades.exe")).toBe(false);
    expect(isNonFileUri("\\\\server\\share\\app.exe")).toBe(false);
    expect(isNonFileUri('"C:\\Program Files\\App\\app.exe"')).toBe(false);
    expect(isNonFileUri("")).toBe(false);
  });
});
