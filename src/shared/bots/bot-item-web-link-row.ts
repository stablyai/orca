// A web link's row: its site's mark, and a Linear issue by its identifier.
import { botItemLinearKeyOfUrl, botItemUrlHost } from './bot-item-link-names'
import type { BotItemLinkBrand, BotItemLinkRow } from './bot-item-link-rows'

const BRAND_HOSTS: readonly [RegExp, BotItemLinkBrand][] = [
  [/(^|\.)github\.com$/, 'github'],
  [/(^|\.)linear\.app$/, 'linear'],
  [/(^|\.)slack\.com$/, 'slack']
]

export function webRow(url: string): Extract<BotItemLinkRow, { kind: 'web' }> {
  const host = botItemUrlHost(url)
  const brand = BRAND_HOSTS.find(([pattern]) => pattern.test(host))?.[1] ?? null
  const base = { kind: 'web' as const, key: `url:${url}`, url, brand, linear: null }
  const linear = brand === 'linear' ? botItemLinearKeyOfUrl(url) : null
  if (linear) {
    return { ...base, title: linear, tip: host, linear }
  }
  const title = url.replace(/^https?:\/\//i, '').replace(/\/$/, '')
  return { ...base, title, tip: host || url }
}
