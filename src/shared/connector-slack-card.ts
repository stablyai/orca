// Mirror of cloud/packages/connector-contract/src/slack-card.ts for the machine side
// (the CLI project keeps rootDir at src/). Parity is enforced in connector-slack-card-parity.test.ts.
import * as z from 'zod'
import { lazyZodSchema } from './schema/lazy-zod-schema'
import {
  codePointLength,
  SLACK_CARD_BLOCK_TYPES,
  SLACK_CARD_LIMITS,
  SLACK_CARD_SERIES_CHART_KINDS,
  trimmedString
} from './connector-slack-card-limits'
import { SlackCardBlockSchema, type SlackCardBlock } from './connector-slack-card-schema'

export {
  SLACK_CARD_BLOCK_TYPES,
  SLACK_CARD_LIMITS,
  SLACK_CARD_SERIES_CHART_KINDS,
  SlackCardBlockSchema,
  type SlackCardBlock
}

const BLOCK_TYPE_LIST = SLACK_CARD_BLOCK_TYPES.join(', ')

function estimateFallbackTextLength(card: {
  title: string
  subtitle?: string
  blocks: readonly SlackCardBlock[]
}): number {
  let length = typeof card.title === 'string' ? codePointLength(card.title) : 0
  if (typeof card.subtitle === 'string') {
    length += 1 + codePointLength(card.subtitle)
  }
  for (const block of card.blocks) {
    if (!block || typeof block !== 'object') {
      continue
    }
    switch (block.type) {
      case 'text':
        if (typeof block.text === 'string') {
          length += 2 + codePointLength(block.text)
        }
        break
      case 'fields':
        if (!Array.isArray(block.fields) || block.fields.length > SLACK_CARD_LIMITS.maxFields) {
          return length
        }
        for (const field of block.fields) {
          if (field && typeof field.label === 'string' && typeof field.value === 'string') {
            length += 3 + codePointLength(field.label) + codePointLength(field.value)
          }
        }
        break
      case 'table':
        if (
          !Array.isArray(block.columns) ||
          !Array.isArray(block.rows) ||
          block.columns.length > SLACK_CARD_LIMITS.maxTableColumns ||
          block.rows.length > SLACK_CARD_LIMITS.maxTableRows
        ) {
          return length
        }
        length += 10 + (typeof block.caption === 'string' ? codePointLength(block.caption) : 0)
        for (const col of block.columns) {
          if (typeof col === 'string') {
            length += 3 + codePointLength(col)
          }
        }
        for (const row of block.rows) {
          if (!Array.isArray(row) || row.length > SLACK_CARD_LIMITS.maxTableColumns) {
            return length
          }
          length += 2
          for (const cell of row) {
            if (typeof cell === 'string' || typeof cell === 'number') {
              length += 3 + codePointLength(String(cell))
            }
          }
          if (length > SLACK_CARD_LIMITS.maxFallbackTextChars) {
            return length
          }
        }
        break
      case 'chart':
        if (!block.chart || typeof block.chart !== 'object') {
          return length
        }
        length += 3 + (typeof block.title === 'string' ? codePointLength(block.title) : 0)
        if (block.chart.kind === 'pie') {
          if (
            !Array.isArray(block.chart.segments) ||
            block.chart.segments.length > SLACK_CARD_LIMITS.maxChartPieSegments
          ) {
            return length
          }
          for (const seg of block.chart.segments) {
            if (seg && typeof seg.label === 'string' && typeof seg.value === 'number') {
              length += 5 + codePointLength(seg.label) + String(seg.value).length
            }
          }
        } else {
          if (
            !Array.isArray(block.chart.categories) ||
            !Array.isArray(block.chart.series) ||
            block.chart.categories.length > SLACK_CARD_LIMITS.maxChartPoints ||
            block.chart.series.length > SLACK_CARD_LIMITS.maxChartSeries
          ) {
            return length
          }
          for (const series of block.chart.series) {
            if (
              !series ||
              typeof series.name !== 'string' ||
              !Array.isArray(series.values) ||
              series.values.length > SLACK_CARD_LIMITS.maxChartPoints
            ) {
              return length
            }
            length += 4 + codePointLength(series.name)
            for (let i = 0; i < block.chart.categories.length; i++) {
              const cat = block.chart.categories[i]
              length +=
                5 +
                (typeof cat === 'string' ? codePointLength(cat) : 0) +
                String(series.values[i] ?? '').length
            }
          }
        }
        break
      case 'image':
        if (typeof block.alt === 'string' && typeof block.url === 'string') {
          length += 4 + codePointLength(block.alt) + codePointLength(block.url)
        }
        break
      case 'divider':
        length += 4
        break
      case 'links':
        if (!Array.isArray(block.links) || block.links.length > SLACK_CARD_LIMITS.maxLinks) {
          return length
        }
        for (const link of block.links) {
          if (link && typeof link.label === 'string' && typeof link.url === 'string') {
            length += 4 + codePointLength(link.label) + codePointLength(link.url)
          }
        }
        break
    }
    if (length > SLACK_CARD_LIMITS.maxFallbackTextChars) {
      return length
    }
  }
  return length
}

function checkBlockMultiplicity(value: unknown, ctx: z.RefinementCtx): void {
  if (!Array.isArray(value)) {
    return
  }
  let tables = 0
  let charts = 0
  let added = 0
  for (let index = 0; index < value.length && added < SLACK_CARD_LIMITS.maxIssues; index++) {
    const block: unknown = value[index]
    if (!block || typeof block !== 'object' || !('type' in block)) {
      continue
    }
    if (block.type === 'table') {
      tables++
      if (tables > SLACK_CARD_LIMITS.maxTables) {
        ctx.addIssue({
          code: 'custom',
          path: [index],
          message: `at most ${SLACK_CARD_LIMITS.maxTables} table per card`
        })
        added++
      }
    } else if (block.type === 'chart') {
      charts++
      if (charts > SLACK_CARD_LIMITS.maxCharts) {
        ctx.addIssue({
          code: 'custom',
          path: [index],
          message: `at most ${SLACK_CARD_LIMITS.maxCharts} charts per card`
        })
        added++
      }
    }
  }
}

export const SlackCardSchema = lazyZodSchema(() =>
  z
    .object({
      title: trimmedString(SLACK_CARD_LIMITS.maxTitleChars, 'title'),
      subtitle: trimmedString(SLACK_CARD_LIMITS.maxSubtitleChars, 'subtitle').optional(),
      blocks: z
        .unknown()
        .superRefine((value, ctx) => {
          if (!Array.isArray(value)) {
            ctx.addIssue({ code: 'custom', message: 'expected an array' })
            return
          }
          if (value.length < 1) {
            ctx.addIssue({ code: 'custom', message: 'must have at least 1 block' })
            return
          }
          if (value.length > SLACK_CARD_LIMITS.maxBlocks - 1) {
            ctx.addIssue({
              code: 'custom',
              message: `at most ${SLACK_CARD_LIMITS.maxBlocks - 1} blocks (at most ${SLACK_CARD_LIMITS.maxBlocks} including title and optional subtitle)`
            })
            return
          }
          checkBlockMultiplicity(value, ctx)
        })
        .pipe(z.array(SlackCardBlockSchema))
    })
    .strict()
    .superRefine((card, ctx) => {
      if (!Array.isArray(card.blocks) || card.blocks.length >= SLACK_CARD_LIMITS.maxBlocks) {
        return
      }
      const compiledBlocks = 1 + (card.subtitle !== undefined ? 1 : 0) + card.blocks.length
      if (compiledBlocks > SLACK_CARD_LIMITS.maxBlocks) {
        ctx.addIssue({
          code: 'custom',
          path: ['blocks'],
          message: `card compiles to ${compiledBlocks} blocks; at most ${SLACK_CARD_LIMITS.maxBlocks} (including title and optional subtitle)`
        })
      }

      let tables = 0
      let charts = 0
      for (const block of card.blocks) {
        if (
          (block?.type === 'table' && ++tables > SLACK_CARD_LIMITS.maxTables) ||
          (block?.type === 'chart' && ++charts > SLACK_CARD_LIMITS.maxCharts)
        ) {
          return
        }
      }

      const fallbackLength = estimateFallbackTextLength(card)
      if (fallbackLength > SLACK_CARD_LIMITS.maxFallbackTextChars) {
        ctx.addIssue({
          code: 'custom',
          message: `card text exceeds ${SLACK_CARD_LIMITS.maxFallbackTextChars} characters (estimated ${fallbackLength})`
        })
      }
    })
)

export type SlackCard = z.infer<typeof SlackCardSchema>

export type SlackCardValidationResult =
  | { ok: true; card: SlackCard }
  | { ok: false; issues: string[] }

function formatIssuePath(path: readonly PropertyKey[]): string {
  if (path.length === 0) {
    return 'card'
  }
  return path.reduce<string>(
    (out, segment) =>
      typeof segment === 'number'
        ? `${out}[${segment}]`
        : out.length === 0
          ? String(segment)
          : `${out}.${String(segment)}`,
    ''
  )
}

function readBlockType(input: unknown, blockIndex: unknown): unknown {
  if (typeof blockIndex !== 'number' || input === null || typeof input !== 'object') {
    return undefined
  }
  const blocks = 'blocks' in input ? input.blocks : undefined
  if (!Array.isArray(blocks)) {
    return undefined
  }
  const block: unknown = blocks[blockIndex]
  return block !== null && typeof block === 'object' && 'type' in block ? block.type : undefined
}

function formatZodIssue(issue: z.core.$ZodIssue, input: unknown): string {
  const pathText = formatIssuePath(issue.path)
  if (issue.code === 'invalid_union' && issue.path.length >= 2 && issue.path[0] === 'blocks') {
    if (issue.path.at(-1) === 'type') {
      const rawType = readBlockType(input, issue.path[1])
      if (rawType === 'button') {
        return `${pathText}: 'button' isn't a card block; use links`
      }
      if (typeof rawType === 'string') {
        return `${pathText}: '${rawType}' isn't a card block; allowed: ${BLOCK_TYPE_LIST}`
      }
      return `${pathText}: must be one of ${BLOCK_TYPE_LIST}`
    }
  }
  if (issue.code === 'unrecognized_keys' && issue.keys.length > 0) {
    return `${pathText}: unknown ${issue.keys.length === 1 ? 'field' : 'fields'} ${issue.keys.map((key) => `'${key}'`).join(', ')}`
  }
  return `${pathText}: ${issue.message}`
}

export function validateSlackCard(input: unknown): SlackCardValidationResult {
  const parsed = SlackCardSchema.safeParse(input)
  if (parsed.success) {
    return { ok: true, card: parsed.data }
  }
  const issues = parsed.error.issues
    .slice(0, SLACK_CARD_LIMITS.maxIssues)
    .map((issue) => formatZodIssue(issue, input))
  return { ok: false, issues }
}
