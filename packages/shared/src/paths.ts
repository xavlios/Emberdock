// Windows device names that can't be used as file names, with or without an extension.
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/**
 * True if `path` (from a build manifest) is a plain relative path that stays inside
 * the install folder on every OS. Manifests use "/" as the only separator.
 * Check this on upload (API) and again before writing (client): never trust the manifest.
 */
export function isSafeRelativePath(path: string): boolean {
  if (path.length === 0 || path.length > 1024) return false;
  // Control chars, backslashes and ":" (drive letters, NTFS streams) are never allowed.
  // eslint-disable-next-line no-control-regex -- matching control chars is the point
  if (/[\u0000-\u001f\\:*?"<>|]/.test(path)) return false;
  if (path.startsWith("/")) return false;
  return path
    .split("/")
    .every(
      (seg) =>
        seg !== "" && seg !== "." && seg !== ".." && !/[. ]$/.test(seg) && !RESERVED.test(seg),
    );
}
