import { AsyncLocalStorage } from "node:async_hooks";
import { createSupabaseClientForApi } from "@/lib/supabase/api-auth";

/**
 * profile-photos is a private bucket. Handlers keep building the canonical
 * (".../object/public/profile-photos/<path>") form; this wrapper swaps every
 * one in a JSON response for a short-lived URL signed WITH THE VIEWER'S TOKEN,
 * so storage RLS decides per object. Incoming signed URLs are converted back,
 * so an expiring token is never persisted.
 *
 * Limit: a URL already issued keeps working until it expires, even if the
 * viewer is suspended or blocked meanwhile.
 */
export const PHOTO_URL_TTL_SECONDS = 15 * 60;
const PUBLIC = "/storage/v1/object/public/profile-photos/";
const SIGNED = /\/storage\/v1\/object\/sign\/profile-photos\/([^"?\\]+)\?token=[^"\\]*/g;

export const memberRequestAuth = new AsyncLocalStorage<string>();

export function canonicalPhotoUrls(text: string): string {
  return text.replace(SIGNED, (_m, path: string) => `${PUBLIC}${decodeURIComponent(path)}`);
}

export async function signPhotoUrls(request: Request, payload: unknown): Promise<unknown> {
  const paths = new Set<string>();
  const walk = (value: unknown, map: (s: string) => string): unknown => {
    if (typeof value === "string") return map(value);
    if (Array.isArray(value)) return value.map((v) => walk(v, map));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, map)]));
    return value;
  };
  const pathOf = (s: string) => (/^https?:\/\//.test(s) && s.includes(PUBLIC) ? s.slice(s.indexOf(PUBLIC) + PUBLIC.length).split("?")[0] : null);
  walk(payload, (s) => { const p = pathOf(s); if (p) paths.add(p); return s; });
  if (!paths.size) return payload;
  const signed = new Map<string, string>();
  try {
    const supabase = await createSupabaseClientForApi(request);
    const { data } = await supabase.storage.from("profile-photos").createSignedUrls([...paths], PHOTO_URL_TTL_SECONDS);
    for (const item of data ?? []) if (item.path && item.signedUrl) signed.set(item.path, item.signedUrl);
  } catch {
    // Unsigned URLs are useless against the private bucket, so nothing leaks.
  }
  return walk(payload, (s) => { const p = pathOf(s); return p ? (signed.get(p) ?? s) : s; });
}

type Handler<A extends unknown[]> = (request: Request, ...rest: A) => Promise<Response> | Response;

export function withSignedPhotos<A extends unknown[]>(handler: Handler<A>) {
  return async (request: Request, ...rest: A): Promise<Response> => {
    let incoming = request;
    if (request.method !== "GET" && request.method !== "HEAD" && (request.headers.get("content-type") ?? "").includes("json")) {
      const body = canonicalPhotoUrls(await request.text());
      const headers = new Headers(request.headers);
      headers.delete("content-length");
      incoming = new Request(request.url, { method: request.method, headers, body });
    }
    const auth = request.headers.get("authorization") ?? "";
    const response = await memberRequestAuth.run(auth, () => handler(incoming, ...rest));
    if (!response.ok || !(response.headers.get("content-type") ?? "").includes("json")) return response;
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    const body = await signPhotoUrls(incoming, await response.json());
    return new Response(JSON.stringify(body), { status: response.status, headers });
  };
}
