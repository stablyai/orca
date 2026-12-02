// Mirror of cloud/packages/connector-contract/src/slack-card.ts schemas for the machine side
// (the CLI project keeps rootDir at src/). Parity is enforced in connector-slack-card-parity.test.ts.
import * as z from 'zod'
import { lazyZodSchema } from './schema/lazy-zod-schema'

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

function validUrl(protocols: readonly string[], maxChars: number, protocolHint: string) {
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
        return ctx.addIssue({ code: 'custom', message: protocolHint })
      }
      if (!protocols.includes(parsed.protocol) || parsed.hostname.length === 0) {
        ctx.addIssue({ code: 'custom', message: protocolHint })
      }
    })
}

function checkUnique(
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

function buildSlackCardBlockSchema() {
  const finiteNumber = z
    .number()
    .refine((value) => Number.isFinite(value), { message: 'must be a finite number' })

  const fieldSchema = z
    .object({
      label: trimmedString(SLACK_CARD_LIMITS.maxFieldFormattedChars, 'label'),
      value: trimmedString(SLACK_CARD_LIMITS.maxFieldFormattedChars, 'value')
    })
    .strict()
    .superRefine((field, ctx) => {
      const formattedLength = codePointLength(field.label) + codePointLength(field.value) + 3
      if (formattedLength > SLACK_CARD_LIMITS.maxFieldFormattedChars) {
        ctx.addIssue({
          code: 'custom',
          message: `formatted field (*label*\\nvalue) must be at most ${SLACK_CARD_LIMITS.maxFieldFormattedChars} characters (it has ${formattedLength})`
        })
      }
    })

  const textBlock = z
    .object({
      type: z.literal('text'),
      text: trimmedString(SLACK_CARD_LIMITS.maxTextChars, 'text'),
      muted: z.literal(true).optional()
    })
    .strict()

  const fieldsBlock = z
    .object({
      type: z.literal('fields'),
      fields: z
        .array(fieldSchema)
        .min(1, { message: 'must have at least 1 field' })
        .max(SLACK_CARD_LIMITS.maxFields, {
          message: `at most ${SLACK_CARD_LIMITS.maxFields} fields per group`
        })
    })
    .strict()

  const tableCell = z.union([z.string().transform((value) => value.trim()), finiteNumber])

  const tableBlock = z
    .object({
      type: z.literal('table'),
      caption: trimmedString(SLACK_CARD_LIMITS.maxTableCaptionChars, 'caption'),
      columns: z
        .array(trimmedString(SLACK_CARD_LIMITS.maxTableChars, 'column header'))
        .min(1, { message: 'must have at least 1 column' })
        .max(SLACK_CARD_LIMITS.maxTableColumns, {
          message: `at most ${SLACK_CARD_LIMITS.maxTableColumns} columns`
        }),
      rows: z
        .array(z.array(tableCell))
        .min(1, { message: 'must have at least 1 row' })
        .max(SLACK_CARD_LIMITS.maxTableRows, {
          message: `at most ${SLACK_CARD_LIMITS.maxTableRows} rows`
        })
    })
    .strict()
    .superRefine((table, ctx) => {
      let totalChars = table.columns.reduce((sum, column) => sum + codePointLength(column), 0)
      for (let rowIndex = 0; rowIndex < table.rows.length; rowIndex++) {
        const row = table.rows[rowIndex]!
        if (row.length !== table.columns.length) {
          ctx.addIssue({
            code: 'custom',
            path: ['rows', rowIndex],
            message: `${row.length} cells for ${table.columns.length} columns`
          })
        }
        for (const cell of row) {
          totalChars += codePointLength(String(cell))
        }
      }
      if (totalChars > SLACK_CARD_LIMITS.maxTableChars) {
        ctx.addIssue({
          code: 'custom',
          message: `table headers and cells must be at most ${SLACK_CARD_LIMITS.maxTableChars} characters total (it has ${totalChars})`
        })
      }
    })

  const pieSegment = z
    .object({
      label: trimmedString(SLACK_CARD_LIMITS.maxChartLabelChars, 'label'),
      value: finiteNumber.refine((value) => value > 0, { message: 'must be greater than 0' })
    })
    .strict()

  const pieChart = z
    .object({
      kind: z.literal('pie'),
      segments: z
        .array(pieSegment)
        .min(1, { message: 'must have at least 1 segment' })
        .max(SLACK_CARD_LIMITS.maxChartPieSegments, {
          message: `at most ${SLACK_CARD_LIMITS.maxChartPieSegments} segments`
        })
    })
    .strict()
    .superRefine((chart, ctx) => {
      checkUnique(
        chart.segments.map((segment) => segment.label),
        ctx,
        (index) => ['segments', index, 'label'],
        (label) => `duplicate segment label "${label}"; segment labels must be unique`
      )
    })

  const seriesSchema = z
    .object({
      name: trimmedString(SLACK_CARD_LIMITS.maxChartLabelChars, 'series name'),
      values: z.array(finiteNumber).min(1, { message: 'must have at least 1 value' })
    })
    .strict()

  const seriesChart = z
    .object({
      kind: z.enum(SLACK_CARD_SERIES_CHART_KINDS),
      categories: z
        .array(trimmedString(SLACK_CARD_LIMITS.maxChartLabelChars, 'category'))
        .min(1, { message: 'must have at least 1 category' })
        .max(SLACK_CARD_LIMITS.maxChartPoints, {
          message: `at most ${SLACK_CARD_LIMITS.maxChartPoints} categories`
        }),
      series: z
        .array(seriesSchema)
        .min(1, { message: 'must have at least 1 series' })
        .max(SLACK_CARD_LIMITS.maxChartSeries, {
          message: `at most ${SLACK_CARD_LIMITS.maxChartSeries} series`
        }),
      xLabel: trimmedString(SLACK_CARD_LIMITS.maxChartAxisLabelChars, 'xLabel').optional(),
      yLabel: trimmedString(SLACK_CARD_LIMITS.maxChartAxisLabelChars, 'yLabel').optional()
    })
    .strict()
    .superRefine((chart, ctx) => {
      checkUnique(
        chart.categories,
        ctx,
        (index) => ['categories', index],
        (category) => `duplicate category "${category}"; categories must be unique`
      )
      checkUnique(
        chart.series.map((series) => series.name),
        ctx,
        (index) => ['series', index, 'name'],
        (name) => `duplicate series name "${name}"; series names must be unique`
      )
      for (let index = 0; index < chart.series.length; index++) {
        const series = chart.series[index]!
        if (series.values.length !== chart.categories.length) {
          ctx.addIssue({
            code: 'custom',
            path: ['series', index, 'values'],
            message: `${series.values.length} values for ${chart.categories.length} categories`
          })
        }
      }
    })

  const chartBlock = z
    .object({
      type: z.literal('chart'),
      title: trimmedString(SLACK_CARD_LIMITS.maxChartTitleChars, 'title'),
      chart: z.discriminatedUnion('kind', [pieChart, seriesChart])
    })
    .strict()

  const imageBlock = z
    .object({
      type: z.literal('image'),
      url: validUrl(['https:'], SLACK_CARD_LIMITS.maxImageUrlChars, 'must start with https://'),
      alt: trimmedString(SLACK_CARD_LIMITS.maxImageAltChars, 'alt')
    })
    .strict()

  const dividerBlock = z.object({ type: z.literal('divider') }).strict()

  const linkItem = z
    .object({
      label: trimmedString(SLACK_CARD_LIMITS.maxLinkLabelChars, 'label'),
      url: validUrl(
        ['https:', 'http:'],
        SLACK_CARD_LIMITS.maxLinkUrlChars,
        'must be a valid http:// or https:// URL'
      )
    })
    .strict()

  const linksBlock = z
    .object({
      type: z.literal('links'),
      links: z
        .array(linkItem)
        .min(1, { message: 'must have at least 1 link' })
        .max(SLACK_CARD_LIMITS.maxLinks, { message: `at most ${SLACK_CARD_LIMITS.maxLinks} links` })
    })
    .strict()

  return z.discriminatedUnion('type', [
    textBlock,
    fieldsBlock,
    tableBlock,
    chartBlock,
    imageBlock,
    dividerBlock,
    linksBlock
  ])
}

export const SlackCardBlockSchema = lazyZodSchema(buildSlackCardBlockSchema)
export type SlackCardBlock = z.infer<typeof SlackCardBlockSchema>
