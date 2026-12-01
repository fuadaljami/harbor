import { describe, expect, it } from "vitest";
import { codeToHotkeyToken, formatHotkeyEvent } from "./hotkey";

describe("hotkey recorder formatting", () => {
  it("derives main key token from KeyboardEvent.code for Shift combos and non-US layouts", () => {
    expect(
      formatHotkeyEvent({
        code: "Digit1",
        key: "!",
        ctrlKey: true,
        altKey: false,
        shiftKey: true,
        metaKey: false,
      }),
    ).toBe("Ctrl+Shift+1");

    expect(
      formatHotkeyEvent({
        code: "KeyK",
        key: "л",
        ctrlKey: true,
        altKey: true,
        shiftKey: false,
        metaKey: false,
      }),
    ).toBe("Ctrl+Alt+K");

    expect(
      formatHotkeyEvent({
        code: "Space",
        key: " ",
        ctrlKey: false,
        altKey: true,
        shiftKey: true,
        metaKey: false,
      }),
    ).toBe("Alt+Shift+Space");
  });

  it("ignores modifier-only presses and rejects unsupported codes", () => {
    expect(
      formatHotkeyEvent({
        code: "ShiftLeft",
        key: "Shift",
        ctrlKey: true,
        altKey: false,
        shiftKey: true,
        metaKey: false,
      }),
    ).toBeNull();

    expect(
      formatHotkeyEvent({
        code: "IntlBackslash",
        key: "<",
        ctrlKey: true,
        altKey: false,
        shiftKey: false,
        metaKey: false,
      }),
    ).toBeNull();

    expect(codeToHotkeyToken("Unidentified")).toBeNull();
    expect(codeToHotkeyToken("F12")).toBe("F12");
    expect(codeToHotkeyToken("ArrowUp")).toBe("ArrowUp");
  });
});
