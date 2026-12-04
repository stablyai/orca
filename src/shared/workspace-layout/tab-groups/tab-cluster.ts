export type TabCluster = {
  id: string
  name: string
  /** #rrggbb from the shared tab color palette. */
  color: string
  /** Persisted per cluster; omitted means expanded. */
  collapsed?: boolean
}

export const TAB_CLUSTER_NAME_MAX_LENGTH = 60
const TAB_CLUSTER_COLOR_PATTERN = /^#[0-9a-f]{6}$/i

export function isTabClusterColor(value: unknown): value is string {
  return typeof value === 'string' && TAB_CLUSTER_COLOR_PATTERN.test(value)
}

/** Trimmed 1–60 characters, or null when the name is empty after trimming. */
export function normalizeTabClusterName(name: string): string | null {
  const trimmed = name.trim()
  return trimmed.length === 0 ? null : trimmed.slice(0, TAB_CLUSTER_NAME_MAX_LENGTH)
}

export function sameTabCluster(
  left: TabCluster | null | undefined,
  right: TabCluster | null | undefined
): boolean {
  return (
    left === right ||
    (left !== undefined &&
      left !== null &&
      right !== undefined &&
      right !== null &&
      left.id === right.id &&
      left.name === right.name &&
      left.color === right.color &&
      (left.collapsed === true) === (right.collapsed === true))
  )
}
