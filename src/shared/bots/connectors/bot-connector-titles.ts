/** What a connector row's title is made of. */
export type BotConnectorTitleParts = {
  key: string
  /** The service, e.g. GitHub or Notion; rows with the same service are told apart. */
  service: string
  /** The one workspace, org or account the row is bound to, when known. */
  place?: string | null
  /** What else tells the row apart, best first; used only beside rows of the same service. */
  hints?: readonly (string | null | undefined)[]
}

/** A Teams company's title among `companies`: two of one domain are told apart by their ids. */
export const teamsTitleParts = (
  { companyId, domain }: { companyId: string; domain?: string | undefined },
  companies: readonly { domain?: string | undefined }[]
): Omit<BotConnectorTitleParts, 'key'> => ({
  service: 'Microsoft Teams',
  place: companies.filter((other) => other.domain === domain).length === 1 ? domain : null,
  hints: [companyId]
})

/** "GitHub · stablyai", drawn so a narrow row cuts the service before the name. */
export type BotConnectorTitle = { service: string; name: string | null }

/** The title as one line; `separator` is the translated " · ". */
export function botConnectorTitleLine(
  { service, name }: BotConnectorTitle,
  separator: string
): string {
  return name ? `${service}${separator}${name}` : service
}

/**
 * Every row's title, by key. A row bound to one place (a Slack or Linear workspace, a GitHub org)
 * always names it. When 2+ rows share a service, rows without a place or with a repeated place
 * also use hints (via Composio, an app's address) to tell their titles apart.
 */
export function botConnectorTitles(
  rows: readonly BotConnectorTitleParts[],
  separator: string
): Map<string, BotConnectorTitle> {
  const byService = new Map<string, BotConnectorTitleParts[]>()
  for (const row of rows) {
    const service = row.service.toLocaleLowerCase()
    byService.set(service, [...(byService.get(service) ?? []), row])
  }
  const titles = new Map<string, BotConnectorTitle>()
  for (const group of byService.values()) {
    for (const [key, title] of groupTitles(group, separator)) {
      titles.set(key, title)
    }
  }
  return titles
}

function groupTitles(
  group: readonly BotConnectorTitleParts[],
  separator: string
): [string, BotConnectorTitle][] {
  if (group.length === 1) {
    const [row] = group
    return [[row.key, { service: row.service, name: row.place || null }]]
  }
  const placeKeys = group.map((row) => row.place?.toLocaleLowerCase() ?? '')
  const placeCounts = new Map<string, number>()
  for (const placeKey of placeKeys) {
    placeCounts.set(placeKey, (placeCounts.get(placeKey) ?? 0) + 1)
  }
  const rows = group.map((row, index) => {
    const place = row.place || null
    const useHints = !place || (placeCounts.get(placeKeys[index]) ?? 0) > 1
    const hints = useHints
      ? (row.hints ?? []).filter((entry): entry is string => Boolean(entry))
      : []
    const titleAt = (level: number): [string, BotConnectorTitle] => {
      const extra = hints[level] ?? null
      const name = place && extra ? `${place}${separator}${extra}` : place || extra
      return [row.key, { service: row.service, name }]
    }
    return { titleAt, hintCount: hints.length, level: 0 }
  })
  const titles = rows.map((row) => row.titleAt(0))
  if (rows.every((row) => row.hintCount < 2)) {
    return titles
  }
  const titleKey = (title: BotConnectorTitle): string =>
    botConnectorTitleLine(title, separator).toLocaleLowerCase()
  const texts = titles.map(([, title]) => titleKey(title))
  while (true) {
    const counts = new Map<string, number>()
    for (const text of texts) {
      counts.set(text, (counts.get(text) ?? 0) + 1)
    }
    if (counts.size === titles.length) {
      return titles
    }
    let advanced = false
    for (const [index, row] of rows.entries()) {
      if (row.level + 1 < row.hintCount && (counts.get(texts[index]) ?? 0) > 1) {
        row.level++
        const title = row.titleAt(row.level)
        titles[index] = title
        texts[index] = titleKey(title[1])
        advanced = true
      }
    }
    if (!advanced) {
      return rows.map((row) => row.titleAt(0))
    }
  }
}
