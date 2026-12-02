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

const NON_PUBLIC_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.localdomain',
  '.home.arpa',
  '.lan',
  '.corp'
] as const

function isNonPublicHost(hostname: string): boolean {
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '')
  if (
    host === '' ||
    host === 'localhost' ||
    NON_PUBLIC_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))
  ) {
    return true
  }
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host)
  if (mappedHex) {
    const hi = Number.parseInt(mappedHex[1]!, 16)
    const lo = Number.parseInt(mappedHex[2]!, 16)
    return isNonPublicIpv4((hi >> 8) & 255, hi & 255, (lo >> 8) & 255)
  }
  const mappedDotted = /^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (mappedDotted) {
    return isNonPublicIpv4(
      Number(mappedDotted[1]),
      Number(mappedDotted[2]),
      Number(mappedDotted[3])
    )
  }
  if (host.includes(':')) {
    return (
      host === '::' ||
      host === '::1' ||
      /^0*:0*:0*:0*:0*:0*:0*:[01]$/.test(host) ||
      host.startsWith('64:ff9b:') ||
      host.startsWith('100::') ||
      host.startsWith('2001:db8:') ||
      /^f[cd][0-9a-f]{2}:/.test(host) ||
      /^fe[89abcdef][0-9a-f]:/.test(host) ||
      /^ff[0-9a-f]{2}:/.test(host)
    )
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
