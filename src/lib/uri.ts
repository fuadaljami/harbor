/**
 * Mirrors `win_shell::is_non_file_uri`: returns `true` when `rawPath` uses a
 * URI or Windows shell namespace scheme rather than a filesystem or UNC path.
 */
export function isNonFileUri(rawPath: string): boolean {
  const trimmed = rawPath.trim().replace(/^"+|"+$/g, "").trim();
  if (!trimmed) {
    return false;
  }
  if (trimmed.includes("://")) {
    return true;
  }
  if (trimmed.startsWith("\\\\")) {
    return false;
  }
  if (/^[a-zA-Z]:/.test(trimmed)) {
    return false;
  }
  const colonIdx = trimmed.indexOf(":");
  if (colonIdx > 0) {
    const prefix = trimmed.slice(0, colonIdx);
    return !prefix.includes("\\") && !prefix.includes("/");
  }
  return false;
}
