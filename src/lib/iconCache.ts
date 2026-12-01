export interface IconEntry {
  signature: string;
  url: string | null;
  status: "loading" | "ready";
}

/**
 * Applies an async icon fetch outcome (resolved URL or `null` fallback on error)
 * only if the item has not transitioned to a different icon signature while in flight.
 */
export function applyIconFetchOutcome(
  currentEntries: Record<string, IconEntry>,
  itemId: string,
  requestSignature: string,
  resolvedUrl: string | null,
): Record<string, IconEntry> | null {
  const latest = currentEntries[itemId];
  if (!latest || latest.signature !== requestSignature) {
    return null;
  }
  return {
    ...currentEntries,
    [itemId]: {
      signature: requestSignature,
      url: resolvedUrl,
      status: "ready",
    },
  };
}
