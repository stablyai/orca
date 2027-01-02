// Keep untrusted markup inert with an opaque-origin, script-free frame and no-network CSP; sandboxing blocks link popups.
export const INERT_HTML_FRAME_HEAD = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'">
<base target="_blank">`

/** Guarantees the strict inert CSP meta head precedes any HTML written for previewing. */
export function ensureInertHtmlDocument(html: string): string {
  return html.startsWith(INERT_HTML_FRAME_HEAD) ? html : `${INERT_HTML_FRAME_HEAD}\n${html}`
}
