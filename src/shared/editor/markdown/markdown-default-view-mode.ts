/** The view a newly opened Markdown file starts in; per-tab toggles still override it. */
export type MarkdownDefaultViewMode = 'source' | 'rich' | 'preview'

export const DEFAULT_MARKDOWN_DEFAULT_VIEW_MODE: MarkdownDefaultViewMode = 'rich'

/** Profiles saved before the setting existed (or with a malformed value) keep opening in Rich. */
export function normalizeMarkdownDefaultViewMode(value: unknown): MarkdownDefaultViewMode {
  if (value === 'source' || value === 'preview') {
    return value
  }
  return DEFAULT_MARKDOWN_DEFAULT_VIEW_MODE
}
