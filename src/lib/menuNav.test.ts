import { describe, expect, it } from "vitest";
import { getNextMenuFocusIndex, isMenuNavKey } from "./menuNav";

describe("context menu keyboard navigation", () => {
  it("recognizes supported menu navigation keys", () => {
    expect(isMenuNavKey("ArrowDown")).toBe(true);
    expect(isMenuNavKey("ArrowUp")).toBe(true);
    expect(isMenuNavKey("Home")).toBe(true);
    expect(isMenuNavKey("End")).toBe(true);
    expect(isMenuNavKey("Tab")).toBe(false);
  });

  it("wraps ArrowDown/ArrowUp and jumps with Home/End", () => {
    expect(getNextMenuFocusIndex(0, -1, "ArrowDown")).toBe(-1);
    expect(getNextMenuFocusIndex(4, -1, "ArrowDown")).toBe(0);
    expect(getNextMenuFocusIndex(4, -1, "ArrowUp")).toBe(3);
    expect(getNextMenuFocusIndex(4, 3, "ArrowDown")).toBe(0);
    expect(getNextMenuFocusIndex(4, 0, "ArrowUp")).toBe(3);
    expect(getNextMenuFocusIndex(4, 2, "Home")).toBe(0);
    expect(getNextMenuFocusIndex(4, 1, "End")).toBe(3);
  });
});
