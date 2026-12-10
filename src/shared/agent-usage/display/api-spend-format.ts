import type { ProviderApiSpend } from '../rate-limits/rate-limit-types'
import { formatContextTokenCount } from '../../native-chat/native-chat-context-usage-summary'

export type ApiSpendDisplay = {
  /** "~$4.20", "~$4.20+" when part of today has no price, "<$0.01", or tokens such as "1.2M". */
  amount: string
  /** The amount counts tokens because nothing used today has a price. */
  tokens: boolean
  /** No usage yet today. */
  idle: boolean
}

/** Spend kept through a refresh shows only while it is still for today (the viewer's local day). */
export function isTodayApiSpend(
  spend: ProviderApiSpend | null | undefined,
  now = new Date()
): boolean {
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  return spend?.day === day
}

function usd(amount: number, fractionDigits: number, locale: string | undefined): string {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits
  }).format(amount)
}

/** Short list-price money: two decimals under $100, whole dollars under $1,000, then "$1.2k". */
export function formatApiSpendUsd(costUsd: number, locale?: string): string {
  if (costUsd > 0 && costUsd < 0.005) {
    return `<${usd(0.01, 2, locale)}`
  }
  if (Math.round(costUsd * 100) < 100 * 100) {
    return usd(costUsd, 2, locale)
  }
  if (Math.round(costUsd) < 1000) {
    return usd(costUsd, 0, locale)
  }
  // The "k" follows the number, so a locale that puts the symbol last reads "1,2k $".
  const parts = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 1,
    maximumFractionDigits: 1
  }).formatToParts(costUsd / 1000)
  const last = parts.findLastIndex((part) => part.type === 'integer' || part.type === 'fraction')
  return parts.map((part, index) => (index === last ? `${part.value}k` : part.value)).join('')
}

export function formatApiSpend(spend: ProviderApiSpend, locale?: string): ApiSpendDisplay {
  const idle = spend.tokens === 0 && !spend.costUsd
  if (idle && spend.pricesKnown) {
    return { amount: usd(0, 0, locale), tokens: false, idle }
  }
  if (spend.costUsd === null || idle) {
    return { amount: formatContextTokenCount(spend.tokens), tokens: true, idle }
  }
  const money = formatApiSpendUsd(spend.costUsd, locale)
  const plus = spend.partlyUnpriced ? '+' : ''
  return {
    amount: money.startsWith('<') ? `${money}${plus}` : `~${money}${plus}`,
    tokens: false,
    idle
  }
}
