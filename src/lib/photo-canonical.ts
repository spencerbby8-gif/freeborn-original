export const PUBLIC_PHOTO_PREFIX = "/storage/v1/object/public/profile-photos/";
const SIGNED_PREFIX = "/storage/v1/object/sign/profile-photos/";
const TOKEN = "?token=";

/**
 * Rewrites signed profile-photo URLs inside a raw JSON request body back to the
 * canonical form, so an expiring token is never persisted.
 *
 * The body is user-controlled, so this is one forward pass on purpose: the
 * regular expression it replaces rescanned the rest of the string from every
 * repeated prefix (quadratic; CodeQL js/polynomial-redos).
 */
export function canonicalPhotoUrls(text: string): string {
  let out = "";
  let copied = 0;
  let at = text.indexOf(SIGNED_PREFIX);
  while (at !== -1) {
    const start = at + SIGNED_PREFIX.length;
    let end = start;
    while (end < text.length && text[end] !== '"' && text[end] !== "?" && text[end] !== "\\") end++;
    let next = end;
    if (end > start && text.startsWith(TOKEN, end)) {
      next = end + TOKEN.length;
      while (next < text.length && text[next] !== '"' && text[next] !== "\\") next++;
      out += text.slice(copied, at) + PUBLIC_PHOTO_PREFIX + jsonSafePath(text.slice(start, end));
      copied = next;
    }
    // A prefix nested inside [start, end) stops at the same delimiter, so it cannot match either.
    at = text.indexOf(SIGNED_PREFIX, next);
  }
  return out + text.slice(copied);
}

/** Decoded, then re-escaped for the surrounding JSON string. Malformed escapes stay as sent. */
function jsonSafePath(path: string): string {
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    // keep the raw path; a bad escape must not turn a request into a 500
  }
  return JSON.stringify(decoded).slice(1, -1);
}
