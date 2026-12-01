const MODIFIER_CODES = new Set([
  "ControlLeft",
  "ControlRight",
  "ShiftLeft",
  "ShiftRight",
  "AltLeft",
  "AltRight",
  "MetaLeft",
  "MetaRight",
  "OSLeft",
  "OSRight",
]);

const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta"]);

const SUPPORTED_NAMED_CODES = new Set([
  "Backquote",
  "Backslash",
  "BracketLeft",
  "BracketRight",
  "Comma",
  "Equal",
  "Minus",
  "Period",
  "Quote",
  "Semicolon",
  "Slash",
  "Backspace",
  "CapsLock",
  "Enter",
  "Space",
  "Tab",
  "Delete",
  "End",
  "Home",
  "Insert",
  "PageDown",
  "PageUp",
  "PrintScreen",
  "ScrollLock",
  "Pause",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "NumLock",
  "NumpadAdd",
  "NumpadDecimal",
  "NumpadDivide",
  "NumpadEnter",
  "NumpadEqual",
  "NumpadMultiply",
  "NumpadSubtract",
  "AudioVolumeDown",
  "AudioVolumeUp",
  "AudioVolumeMute",
  "VolumeDown",
  "VolumeUp",
  "VolumeMute",
  "MediaPlay",
  "MediaPause",
  "MediaPlayPause",
  "MediaStop",
  "MediaTrackNext",
  "MediaTrackPrevious",
]);

export interface HotkeyKeyEventLike {
  code: string;
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

/**
 * Converts a DOM `KeyboardEvent.code` into a canonical token accepted by
 * `tauri-plugin-global-shortcut`, or `null` if unsupported.
 */
export function codeToHotkeyToken(code: string): string | null {
  if (!code || MODIFIER_CODES.has(code)) {
    return null;
  }

  const keyMatch = /^Key([A-Z])$/.exec(code);
  if (keyMatch?.[1]) {
    return keyMatch[1];
  }

  const digitMatch = /^Digit([0-9])$/.exec(code);
  if (digitMatch?.[1]) {
    return digitMatch[1];
  }

  const fnMatch = /^F([1-9]|1[0-9]|2[0-4])$/.exec(code);
  if (fnMatch?.[1]) {
    return `F${fnMatch[1]}`;
  }

  const numpadDigitMatch = /^Numpad([0-9])$/.exec(code);
  if (numpadDigitMatch?.[1]) {
    return `Numpad${numpadDigitMatch[1]}`;
  }

  if (SUPPORTED_NAMED_CODES.has(code)) {
    return code;
  }

  return null;
}

export function formatHotkeyEvent(e: HotkeyKeyEventLike): string | null {
  if (MODIFIER_CODES.has(e.code) || MODIFIER_KEYS.has(e.key)) {
    return null;
  }

  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (e.metaKey) parts.push("Super");

  if (parts.length === 0) {
    return null;
  }

  const mainToken = codeToHotkeyToken(e.code);
  if (!mainToken) {
    return null;
  }

  parts.push(mainToken);
  return parts.join("+");
}
