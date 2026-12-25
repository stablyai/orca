export const BROWSER_FAMILY_LABELS: Record<string, string> = {
  chrome: 'Google Chrome',
  chromium: 'Chromium',
  comet: 'Comet',
  helium: 'Helium',
  vivaldi: 'Vivaldi',
  'ego-lite': 'Ego Lite',
  arc: 'Arc',
  edge: 'Microsoft Edge',
  brave: 'Brave',
  firefox: 'Firefox',
  safari: 'Safari',
  manual: 'File'
}

/** Resolve a user-supplied browser family id or display label (e.g. "Google Chrome") to its family id. */
export function resolveBrowserFamilyInput(raw: string): string {
  const trimmed = raw.trim()
  const lower = trimmed.toLowerCase()
  for (const [family, label] of Object.entries(BROWSER_FAMILY_LABELS)) {
    if (family === 'manual') {
      continue
    }
    const labelLower = label.toLowerCase()
    if (family === lower || labelLower === lower || `${labelLower} (${family})` === lower) {
      return family
    }
  }
  return trimmed
}
