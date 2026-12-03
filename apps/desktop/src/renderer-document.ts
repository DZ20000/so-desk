import { randomBytes } from "node:crypto";

/** The build placeholder for the per-document style nonce in renderer HTML documents. */
export const STYLE_NONCE_TOKEN = "__SOVEREIGN_STYLE_NONCE__";

/** 128 bits of fresh entropy per served document, base64 encoded as CSP requires. */
export function createStyleNonce(): string {
  return randomBytes(16).toString("base64");
}

/**
 * Replaces every placeholder in one HTML document with a single fresh nonce, so the CSP meta and the
 * `csp-nonce` meta always match. Documents without the placeholder are returned unchanged.
 */
export function withStyleNonce(html: string, nonce: string = createStyleNonce()): string {
  if (!/^[A-Za-z0-9+/]{16,}={0,2}$/u.test(nonce)) throw new Error("Style nonce is malformed.");
  return html.split(STYLE_NONCE_TOKEN).join(nonce);
}

/** Serves a renderer HTML file with a fresh nonce and no caching. */
export function rendererDocumentResponse(html: string): Response {
  const body = withStyleNonce(html);
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}
