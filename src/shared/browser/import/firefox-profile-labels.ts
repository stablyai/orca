import type { BrowserDetectedInfo } from '../runtime/runtime-browser-contracts'

const INVALID_LABEL_CHAR = /[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/gu
const labelKey = (value: string) =>
  value
    .replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}\u2800]/gu, '')
    .normalize('NFKC')
    .replace(/\s+/gu, ' ')
    .trim()

export function isFirefoxCustomProfileId(id: string): boolean {
  return /^custom-[0-9a-f]{16}$/.test(id)
}

export function firefoxRegisteredName(value: string): string | undefined {
  // Names are shown in both the picker and a terminal.
  return value.length <= 1024 && value.replace(INVALID_LABEL_CHAR, '') === value && labelKey(value)
    ? value
    : undefined
}

export function firefoxFolderLabels(leaves: string[]): (string | undefined)[] {
  const labels = new Map<string, string | undefined>()
  for (const leaf of leaves) {
    const key = labelKey(leaf)
    labels.set(key, labels.has(key) ? undefined : firefoxRegisteredName(leaf))
  }
  return leaves.map((leaf) => labels.get(labelKey(leaf)))
}

export function firefoxSourceLabel(first: string, second: string | undefined): string {
  const primary = first.replace(INVALID_LABEL_CHAR, '�')
  const detail = second?.replace(INVALID_LABEL_CHAR, '�')
  return detail && detail !== primary ? `${primary} · ${detail}` : primary
}

function pickerProfiles(profiles: BrowserDetectedInfo['profiles']) {
  const rows = profiles.map((profile) => ({
    ...profile,
    name: firefoxSourceLabel(profile.name, profile.directory)
  }))
  if (new Set(rows.map(({ name }) => labelKey(name))).size < rows.length) {
    rows.forEach((row, i) => {
      row.name = `${i + 1}. ${row.name}`
    })
  }
  return rows
}

// Qualify the picker labels only. A directory, never the label, identifies a saved import.
export function browserPickerSources(browsers: BrowserDetectedInfo[]): BrowserDetectedInfo[] {
  return browsers.map((browser) =>
    browser.family === 'firefox' && browser.profiles.length > 1
      ? { ...browser, profiles: pickerProfiles(browser.profiles) }
      : browser
  )
}
