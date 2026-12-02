// Mirror of cloud/packages/connector-contract/src/slack-card-limits.ts for the machine side
// (the CLI project keeps rootDir at src/). Parity is enforced in connector-slack-card-parity.test.ts.
import * as z from 'zod'

export const SLACK_CARD_LIMITS = {
  maxBlocks: 50,
  maxTitleChars: 150,
  maxSubtitleChars: 3_000,
  maxTextChars: 3_000,
  maxFields: 10,
  maxFieldFormattedChars: 2_000,
  maxTables: 1,
  maxTableCaptionChars: 150,
  maxTableColumns: 20,
  maxTableRows: 100,
  maxTableChars: 10_000,
  maxCharts: 2,
  maxChartTitleChars: 50,
  maxChartLabelChars: 20,
  maxChartAxisLabelChars: 50,
  maxChartPieSegments: 12,
  maxChartPoints: 20,
  maxChartSeries: 12,
  maxImageUrlChars: 3_000,
  maxImageAltChars: 2_000,
  maxLinks: 25,
  maxLinkLabelChars: 75,
  maxLinkUrlChars: 3_000,
  maxFallbackTextChars: 39_000,
  maxIssues: 20
} as const

export const SLACK_CARD_BLOCK_TYPES = [
  'text',
  'fields',
  'table',
  'chart',
  'image',
  'divider',
  'links'
] as const

export const SLACK_CARD_SERIES_CHART_KINDS = ['bar', 'line', 'area'] as const

export const codePointLength = (value: string): number => Array.from(value).length

export function trimmedString(maxChars: number, label = 'value') {
  return z
    .string()
    .transform((value) => value.trim())
    .superRefine((value, ctx) => {
      const length = codePointLength(value)
      if (length === 0) {
        ctx.addIssue({ code: 'custom', message: `${label} cannot be empty` })
        return
      }
      if (length > maxChars) {
        ctx.addIssue({
          code: 'custom',
          message: `at most ${maxChars} characters (it has ${length})`
        })
      }
    })
}

function isNonPublicIpv4(a: number, b: number, c: number): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  )
}

const NON_PUBLIC_EXACT_HOSTS = new Set(['', 'localhost', 'home.arpa'])

const NON_PUBLIC_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.localdomain',
  '.home.arpa',
  '.lan',
  '.corp'
] as const

function isGlobalUnicastIpv6(host: string): boolean {
  const firstHextet = /^([0-9a-f]{1,4}):/.exec(host)
  if (!firstHextet) {
    return false
  }
  const head = Number.parseInt(firstHextet[1]!, 16)
  // Only 2000::/3 (0x2000..0x3fff) is global unicast; reject special-purpose sub-ranges too.
  if (head < 0x2000 || head > 0x3fff) {
    return false
  }
  return !(
    host.startsWith('2001:db8:') ||
    host.startsWith('2001:0db8:') ||
    host.startsWith('2001:2:') ||
    host.startsWith('2001:0002:') ||
    host.startsWith('2001::') ||
    host.startsWith('2002:') ||
    /^2001:0?0?[12][0-9a-f]:/.test(host) ||
    /^3fff:(?:0?[0-9a-f]{1,3}|[0][0-9a-f]{3})?(?::|$)/.test(host)
  )
}

function isNonPublicHost(hostname: string): boolean {
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '')
  if (
    NON_PUBLIC_EXACT_HOSTS.has(host) ||
    NON_PUBLIC_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))
  ) {
    return true
  }
  if (host.includes(':')) {
    return !isGlobalUnicastIpv6(host)
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (ipv4) {
    return isNonPublicIpv4(Number(ipv4[1]), Number(ipv4[2]), Number(ipv4[3]))
  }
  return !host.includes('.')
}

export function validUrl(
  protocols: readonly string[],
  maxChars: number,
  protocolHint: string,
  requirePublicHost = false
) {
  return z
    .string()
    .transform((value) => value.trim())
    .superRefine((value, ctx) => {
      const length = codePointLength(value)
      if (length === 0) {
        ctx.addIssue({ code: 'custom', message: 'URL cannot be empty' })
        return
      }
      if (length > maxChars) {
        ctx.addIssue({
          code: 'custom',
          message: `at most ${maxChars} characters (it has ${length})`
        })
        return
      }
      let parsed: URL
      try {
        parsed = new URL(value)
      } catch {
        ctx.addIssue({ code: 'custom', message: protocolHint })
        return
      }
      if (!protocols.includes(parsed.protocol) || parsed.hostname.length === 0) {
        ctx.addIssue({ code: 'custom', message: protocolHint })
        return
      }
      if (requirePublicHost && isNonPublicHost(parsed.hostname)) {
        ctx.addIssue({ code: 'custom', message: 'must use a public https:// host' })
      }
    })
}

export function boundedArray<T extends z.ZodType>(
  item: T,
  min: number,
  max: number,
  minMessage: string,
  maxMessage: string
) {
  return z
    .unknown()
    .superRefine((value, ctx) => {
      if (!Array.isArray(value)) {
        ctx.addIssue({ code: 'custom', message: 'expected an array' })
        return
      }
      if (value.length < min) {
        ctx.addIssue({ code: 'custom', message: minMessage })
        return
      }
      if (value.length > max) {
        ctx.addIssue({ code: 'custom', message: maxMessage })
      }
    })
    .pipe(z.array(item))
}

export function checkTableRowsPreParse(value: unknown, ctx: z.RefinementCtx): void {
  if (!Array.isArray(value)) {
    ctx.addIssue({ code: 'custom', message: 'expected an array' })
    return
  }
  if (value.length < 1) {
    ctx.addIssue({ code: 'custom', message: 'must have at least 1 row' })
    return
  }
  if (value.length > SLACK_CARD_LIMITS.maxTableRows) {
    ctx.addIssue({ code: 'custom', message: `at most ${SLACK_CARD_LIMITS.maxTableRows} rows` })
    return
  }
  let issues = 0
  for (let r = 0; r < value.length && issues < SLACK_CARD_LIMITS.maxIssues; r++) {
    const row: unknown = value[r]
    if (!Array.isArray(row)) {
      ctx.addIssue({ code: 'custom', path: [r], message: 'expected an array' })
      issues++
      continue
    }
    if (row.length > SLACK_CARD_LIMITS.maxTableColumns) {
      ctx.addIssue({
        code: 'custom',
        path: [r],
        message: `at most ${SLACK_CARD_LIMITS.maxTableColumns} cells per row`
      })
      issues++
      continue
    }
    for (let c = 0; c < row.length && issues < SLACK_CARD_LIMITS.maxIssues; c++) {
      const cell: unknown = row[c]
      if (typeof cell !== 'string' && !(typeof cell === 'number' && Number.isFinite(cell))) {
        ctx.addIssue({
          code: 'custom',
          path: [r, c],
          message: 'cell must be a string or finite number'
        })
        issues++
      }
    }
  }
}

export function checkUnique(
  values: readonly string[],
  ctx: z.RefinementCtx,
  pathOf: (index: number) => PropertyKey[],
  messageOf: (value: string) => string
) {
  const seen = new Set<string>()
  for (let index = 0; index < values.length; index++) {
    const value = values[index]!
    if (seen.has(value)) {
      ctx.addIssue({ code: 'custom', path: pathOf(index), message: messageOf(value) })
    } else {
      seen.add(value)
    }
  }
}
