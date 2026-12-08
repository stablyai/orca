export const CHART_SLUG_REGEX = /^[a-z0-9][a-z0-9-]{0,63}$/

const WINDOWS_RESERVED_SLUGS = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i

export function isValidChartSlug(value: string): boolean {
  if (!CHART_SLUG_REGEX.test(value)) {
    return false
  }
  if (value.includes('..') || value.includes('/') || value.includes('\\')) {
    return false
  }
  return !WINDOWS_RESERVED_SLUGS.test(value)
}

export function normalizeChartSlug(name: string): string {
  const collapsed = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '')

  if (!collapsed) {
    return 'chart'
  }
  if (WINDOWS_RESERVED_SLUGS.test(collapsed)) {
    return `chart-${collapsed}`.slice(0, 64)
  }
  return collapsed
}
