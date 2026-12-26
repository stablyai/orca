export const STATUS_BAR_SIZES = [100, 115, 130] as const
export type StatusBarSize = (typeof STATUS_BAR_SIZES)[number]
export const DEFAULT_STATUS_BAR_SIZE = STATUS_BAR_SIZES[0]

export function normalizeStatusBarSize(value: unknown): StatusBarSize {
  return STATUS_BAR_SIZES.find((size) => size === value) ?? DEFAULT_STATUS_BAR_SIZE
}
