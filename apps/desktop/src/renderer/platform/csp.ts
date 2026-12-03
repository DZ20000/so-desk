/**
 * Per-document style nonce. Each shell writes a fresh value into
 * `<meta property="csp-nonce" nonce="…">` and into the document's style-src. React Aria reads the
 * same element for the style elements it injects; CodeMirror receives it through EditorView.cspNonce.
 * The `nonce` property is used because browsers hide the attribute value after parsing.
 *
 * A surviving build placeholder (for example `__TAURI_STYLE_NONCE__`) means the serving path did
 * not replace it, so it is rejected rather than used as if it were a real nonce.
 */
const PLACEHOLDER = /^__[A-Z0-9_]+__$/u;
// Tauri's bundled-asset nonce is a random u64 in decimal; the slot protocol and Electron use base64.
const NONCE_VALUE = /^[A-Za-z0-9+/_-]{8,}={0,2}$/u;

export function documentNonce(doc: Document = document): string | undefined {
  const meta = doc.querySelector<HTMLMetaElement>('meta[property="csp-nonce"], meta[name="csp-nonce"]');
  const value = meta?.nonce || meta?.getAttribute("nonce") || "";
  if (value.length === 0 || PLACEHOLDER.test(value) || !NONCE_VALUE.test(value)) return undefined;
  return value;
}

/** Startup check for production V2 documents: a missing or unresolved nonce is a startup failure. */
export function assertDocumentNonce(doc: Document = document): string {
  const nonce = documentNonce(doc);
  if (nonce === undefined) throw new Error("This document has no valid per-document style nonce.");
  return nonce;
}
