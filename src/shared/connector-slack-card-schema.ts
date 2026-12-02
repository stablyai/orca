// Mirror of cloud/packages/connector-contract/src/slack-card-schema.ts for the machine side
// (the CLI project keeps rootDir at src/). Parity is enforced in connector-slack-card-parity.test.ts.
import * as z from 'zod'
import { lazyZodSchema } from './schema/lazy-zod-schema'
import {
  boundedArray,
  checkUnique,
  codePointLength,
  SLACK_CARD_LIMITS,
  SLACK_CARD_SERIES_CHART_KINDS,
  trimmedString,
  validUrl
} from './connector-slack-card-limits'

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
      fields: boundedArray(
        fieldSchema,
        1,
        SLACK_CARD_LIMITS.maxFields,
        'must have at least 1 field',
        `at most ${SLACK_CARD_LIMITS.maxFields} fields per group`
      )
    })
    .strict()

  const tableCell = z.union([z.string().transform((value) => value.trim()), finiteNumber])

  const tableRow = boundedArray(
    tableCell,
    0,
    SLACK_CARD_LIMITS.maxTableColumns,
    'row must be an array',
    `at most ${SLACK_CARD_LIMITS.maxTableColumns} cells per row`
  )

  const tableBlock = z
    .object({
      type: z.literal('table'),
      caption: trimmedString(SLACK_CARD_LIMITS.maxTableCaptionChars, 'caption'),
      columns: boundedArray(
        trimmedString(SLACK_CARD_LIMITS.maxTableChars, 'column header'),
        1,
        SLACK_CARD_LIMITS.maxTableColumns,
        'must have at least 1 column',
        `at most ${SLACK_CARD_LIMITS.maxTableColumns} columns`
      ),
      rows: boundedArray(
        tableRow,
        1,
        SLACK_CARD_LIMITS.maxTableRows,
        'must have at least 1 row',
        `at most ${SLACK_CARD_LIMITS.maxTableRows} rows`
      )
    })
    .strict()
    .superRefine((table, ctx) => {
      if (
        !Array.isArray(table.columns) ||
        !Array.isArray(table.rows) ||
        table.columns.length > SLACK_CARD_LIMITS.maxTableColumns ||
        table.rows.length > SLACK_CARD_LIMITS.maxTableRows
      ) {
        return
      }
      let totalChars = 0
      for (const column of table.columns) {
        if (typeof column !== 'string') {
          return
        }
        totalChars += codePointLength(column)
      }
      for (let rowIndex = 0; rowIndex < table.rows.length; rowIndex++) {
        const row = table.rows[rowIndex]
        if (!Array.isArray(row) || row.length > SLACK_CARD_LIMITS.maxTableColumns) {
          return
        }
        if (row.length !== table.columns.length) {
          ctx.addIssue({
            code: 'custom',
            path: ['rows', rowIndex],
            message: `${row.length} cells for ${table.columns.length} columns`
          })
        }
        for (const cell of row) {
          if (typeof cell !== 'string' && typeof cell !== 'number') {
            return
          }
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
      segments: boundedArray(
        pieSegment,
        1,
        SLACK_CARD_LIMITS.maxChartPieSegments,
        'must have at least 1 segment',
        `at most ${SLACK_CARD_LIMITS.maxChartPieSegments} segments`
      )
    })
    .strict()
    .superRefine((chart, ctx) => {
      if (
        !Array.isArray(chart.segments) ||
        chart.segments.length > SLACK_CARD_LIMITS.maxChartPieSegments
      ) {
        return
      }
      const labels: string[] = []
      for (const segment of chart.segments) {
        if (!segment || typeof segment !== 'object' || typeof segment.label !== 'string') {
          return
        }
        labels.push(segment.label)
      }
      checkUnique(
        labels,
        ctx,
        (index) => ['segments', index, 'label'],
        (label) => `duplicate segment label "${label}"; segment labels must be unique`
      )
    })

  const seriesSchema = z
    .object({
      name: trimmedString(SLACK_CARD_LIMITS.maxChartLabelChars, 'series name'),
      values: boundedArray(
        finiteNumber,
        1,
        SLACK_CARD_LIMITS.maxChartPoints,
        'must have at least 1 value',
        `at most ${SLACK_CARD_LIMITS.maxChartPoints} values per series`
      )
    })
    .strict()

  const seriesChart = z
    .object({
      kind: z.enum(SLACK_CARD_SERIES_CHART_KINDS),
      categories: boundedArray(
        trimmedString(SLACK_CARD_LIMITS.maxChartLabelChars, 'category'),
        1,
        SLACK_CARD_LIMITS.maxChartPoints,
        'must have at least 1 category',
        `at most ${SLACK_CARD_LIMITS.maxChartPoints} categories`
      ),
      series: boundedArray(
        seriesSchema,
        1,
        SLACK_CARD_LIMITS.maxChartSeries,
        'must have at least 1 series',
        `at most ${SLACK_CARD_LIMITS.maxChartSeries} series`
      ),
      xLabel: trimmedString(SLACK_CARD_LIMITS.maxChartAxisLabelChars, 'xLabel').optional(),
      yLabel: trimmedString(SLACK_CARD_LIMITS.maxChartAxisLabelChars, 'yLabel').optional()
    })
    .strict()
    .superRefine((chart, ctx) => {
      if (
        !Array.isArray(chart.categories) ||
        !Array.isArray(chart.series) ||
        chart.categories.length > SLACK_CARD_LIMITS.maxChartPoints ||
        chart.series.length > SLACK_CARD_LIMITS.maxChartSeries
      ) {
        return
      }
      if (chart.categories.some((category) => typeof category !== 'string')) {
        return
      }
      checkUnique(
        chart.categories,
        ctx,
        (index) => ['categories', index],
        (category) => `duplicate category "${category}"; categories must be unique`
      )
      const seriesNames: string[] = []
      for (const series of chart.series) {
        if (
          !series ||
          typeof series !== 'object' ||
          typeof series.name !== 'string' ||
          !Array.isArray(series.values) ||
          series.values.length > SLACK_CARD_LIMITS.maxChartPoints
        ) {
          return
        }
        seriesNames.push(series.name)
      }
      checkUnique(
        seriesNames,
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
      url: validUrl(
        ['https:'],
        SLACK_CARD_LIMITS.maxImageUrlChars,
        'must start with https://',
        true
      ),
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
      links: boundedArray(
        linkItem,
        1,
        SLACK_CARD_LIMITS.maxLinks,
        'must have at least 1 link',
        `at most ${SLACK_CARD_LIMITS.maxLinks} links`
      )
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
