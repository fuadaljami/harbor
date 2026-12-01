import { describe, expect, it } from "vitest";
import { applyIconFetchOutcome, type IconEntry } from "./iconCache";

describe("icon store stale-signature guard", () => {
  it("drops stale rejection fallback when a newer signature is already tracked", () => {
    const current: Record<string, IconEntry> = {
      "item-1": {
        signature: "new-icon.png||app.exe",
        url: "asset://new-icon.png",
        status: "ready",
      },
    };

    const next = applyIconFetchOutcome(
      current,
      "item-1",
      "old-icon.png||app.exe",
      null,
    );
    expect(next).toBeNull();
    expect(current["item-1"]?.url).toBe("asset://new-icon.png");
  });

  it("writes fallback or resolved URL when signature still matches", () => {
    const current: Record<string, IconEntry> = {
      "item-1": {
        signature: "|bin.exe|bin.exe",
        url: null,
        status: "loading",
      },
    };

    const failed = applyIconFetchOutcome(current, "item-1", "|bin.exe|bin.exe", null);
    expect(failed?.["item-1"]).toEqual({
      signature: "|bin.exe|bin.exe",
      url: null,
      status: "ready",
    });

    const succeeded = applyIconFetchOutcome(
      current,
      "item-1",
      "|bin.exe|bin.exe",
      "asset://cached.png",
    );
    expect(succeeded?.["item-1"]?.url).toBe("asset://cached.png");
  });

  it("drops in-flight resolution when the item was deleted from tracked entries", () => {
    const current: Record<string, IconEntry> = {};
    const next = applyIconFetchOutcome(
      current,
      "deleted-item",
      "|deleted.exe|deleted.exe",
      "asset://deleted.png",
    );
    expect(next).toBeNull();
    expect(current["deleted-item"]).toBeUndefined();
  });
});
