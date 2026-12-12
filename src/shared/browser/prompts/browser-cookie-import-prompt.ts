export type BrowserCookieImportPromptAction = 'import' | 'refresh'
export type BrowserCookieImportPromptDecision = 'allow' | 'deny'

/** Shown on a browser page when an agent asks to import or refresh site cookies from another browser. */
export type BrowserCookieImportPrompt = {
  action: BrowserCookieImportPromptAction
  sites: string[]
  moreSiteCount?: number
  sourceLabel: string
}

export const isBrowserCookieImportPromptDecision = (
  value: unknown
): value is BrowserCookieImportPromptDecision => value === 'allow' || value === 'deny'
