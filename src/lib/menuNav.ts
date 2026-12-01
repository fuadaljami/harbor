export type MenuNavKey = "ArrowDown" | "ArrowUp" | "Home" | "End";

export function isMenuNavKey(key: string): key is MenuNavKey {
  return (
    key === "ArrowDown" ||
    key === "ArrowUp" ||
    key === "Home" ||
    key === "End"
  );
}

/**
 * Computes the next enabled menu item index for WAI-ARIA menu keyboard navigation.
 * Returns `-1` when `totalItems <= 0`.
 */
export function getNextMenuFocusIndex(
  totalItems: number,
  currentIndex: number,
  key: MenuNavKey,
): number {
  if (totalItems <= 0) {
    return -1;
  }
  switch (key) {
    case "Home":
      return 0;
    case "End":
      return totalItems - 1;
    case "ArrowDown":
      return currentIndex < 0 ? 0 : (currentIndex + 1) % totalItems;
    case "ArrowUp":
      return currentIndex < 0
        ? totalItems - 1
        : (currentIndex - 1 + totalItems) % totalItems;
  }
}
