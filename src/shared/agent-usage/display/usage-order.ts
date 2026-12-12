const USAGE_ORDERS = ['least-left', 'most-left', 'soonest-reset', 'fixed'] as const

/** How usage providers line up in the status bar and the usage popover. */
export type UsageOrder = (typeof USAGE_ORDERS)[number]

export const DEFAULT_USAGE_ORDER: UsageOrder = 'least-left'

export function normalizeUsageOrder(value: unknown): UsageOrder {
  return USAGE_ORDERS.find((order) => order === value) ?? DEFAULT_USAGE_ORDER
}
