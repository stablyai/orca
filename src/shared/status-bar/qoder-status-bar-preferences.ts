import { normalizeStatusBarUsageFormat, type StatusBarUsageFormat } from './status-bar-usage-format'
import type { StatusBarItem } from '../ui-chrome/ui-chrome-types'

/** New paired clients advertise this so upgraded hosts can tell explicit Qoder choices from older whole-field writes. */
export const QODER_STATUS_BAR_CLIENT_CAPABILITY = 'ui.qoder-status-bar.v1' as const

export type QoderItemChoice = {
  items: StatusBarItem[]
  preference: boolean
  needsSave: boolean
}

/** Restores a Qoder item dropped by an older host while keeping an explicit hide. */
export function reconcileQoderStatusBarItemChoice(
  items: readonly StatusBarItem[],
  preference: boolean | undefined
): QoderItemChoice {
  const hasQoder = items.includes('qoder')
  if (preference === true && !hasQoder) {
    return { items: [...items, 'qoder'], preference: true, needsSave: true }
  }
  return {
    items: [...items],
    preference: hasQoder,
    needsSave: preference !== hasQoder
  }
}

export type QoderUsageFormatChoice = {
  format: StatusBarUsageFormat
  backup: string | undefined
  needsSave: boolean
}

/** Restores byProvider.qoder stripped by an older host while keeping an intentional clear. */
export function reconcileQoderUsageFormatChoice(
  rawFormat: unknown,
  backup: unknown
): QoderUsageFormatChoice {
  const normalized = normalizeStatusBarUsageFormat(rawFormat)
  const savedOverride = typeof backup === 'string' ? backup : undefined
  let format = normalized
  let currentOverride = normalized.byProvider?.qoder
  if (savedOverride !== undefined && currentOverride === undefined) {
    format = {
      ...normalized,
      byProvider: { ...normalized.byProvider, qoder: savedOverride }
    }
    currentOverride = savedOverride
  }
  return {
    format,
    backup: currentOverride,
    needsSave: format !== normalized || backup !== currentOverride
  }
}
