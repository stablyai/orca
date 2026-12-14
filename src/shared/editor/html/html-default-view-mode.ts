/** How a click on an HTML file in the file explorer opens it. */
export type HtmlDefaultViewMode = 'source' | 'preview'

export const DEFAULT_HTML_DEFAULT_VIEW_MODE: HtmlDefaultViewMode = 'preview'

/** Profiles saved before the setting existed (or with a malformed value) open the rendered page. */
export function normalizeHtmlDefaultViewMode(value: unknown): HtmlDefaultViewMode {
  return value === 'source' ? 'source' : DEFAULT_HTML_DEFAULT_VIEW_MODE
}

export type HtmlDefaultViewSettings = {
  /** How a File Explorer click opens .html files; absent = Preview. */
  htmlDefaultViewMode?: HtmlDefaultViewMode
}
