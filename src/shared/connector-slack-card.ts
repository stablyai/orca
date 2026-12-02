// Mirror of cloud/packages/connector-contract/src/slack-card.ts for the machine side
// (the CLI project keeps rootDir at src/). Parity is enforced in connector-slack-card-parity.test.ts.
import * as z from 'zod'
import { lazyZodSchema } from './schema/lazy-zod-schema'
import {
  boundedArray,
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
  let length = codePointLength(card.title)
  if (card.subtitle) {
    length += 1 + codePointLength(card.subtitle)
  }
  for (const block of card.blocks) {
    switch (block.type) {
      case 'text':
        length += 2 + codePointLength(block.text)
        break
      case 'fields':
        for (const field of block.fields) {
          length += 3 + codePointLength(field.label) + codePointLength(field.value)
        }
        break
      case 'table':
        length += 10 + codePointLength(block.caption)
        for (const col of block.columns) {
          length += 3 + codePointLength(col)
        }
        for (const row of block.rows) {
          if (row.length > SLACK_CARD_LIMITS.maxTableColumns) {
            return length
          }
          length += 2
          for (const cell of row) {
            length += 3 + codePointLength(String(cell))
          }
          if (length > SLACK_CARD_LIMITS.maxFallbackTextChars) {
            return length
          }
        }
        break
      case 'chart':
        length += 3 + codePointLength(block.title)
        if (block.chart.kind === 'pie') {
          for (const seg of block.chart.segments) {
            length += 5 + codePointLength(seg.label) + String(seg.value).length
          }
        } else {
          for (const series of block.chart.series) {
            length += 4 + codePointLength(series.name)
            for (let i = 0; i < block.chart.categories.length; i++) {
              length +=
                5 +
                codePointLength(block.chart.categories[i] ?? '') +
                String(series.values[i] ?? '').length
            }
          }
        }
        break
      case 'image':
        length += 4 + codePointLength(block.alt) + codePointLength(block.url)
        break
      case 'divider':
        length += 4
        break
      case 'links':
        for (const link of block.links) {
          length += 4 + codePointLength(link.label) + codePointLength(link.url)
        }
        break
    }
  }
  return length
}

export const SlackCardSchema = lazyZodSchema(() =>
  z
    .object({
      title: trimmedString(SLACK_CARD_LIMITS.maxTitleChars, 'title'),
      subtitle: trimmedString(SLACK_CARD_LIMITS.maxSubtitleChars, 'subtitle').optional(),
      blocks: boundedArray(
        SlackCardBlockSchema,
        1,
        SLACK_CARD_LIMITS.maxBlocks - 1,
        'must have at least 1 block',
        `at most ${SLACK_CARD_LIMITS.maxBlocks - 1} blocks (at most ${SLACK_CARD_LIMITS.maxBlocks} including title and optional subtitle)`
      )
    })
    .strict()
    .superRefine((card, ctx) => {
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
      for (let index = 0; index < card.blocks.length; index++) {
        const block = card.blocks[index]!
        if (block.type === 'table') {
          tables++
          if (tables > SLACK_CARD_LIMITS.maxTables) {
            ctx.addIssue({
              code: 'custom',
              path: ['blocks', index],
              message: `at most ${SLACK_CARD_LIMITS.maxTables} table per card`
            })
          }
        } else if (block.type === 'chart') {
          charts++
          if (charts > SLACK_CARD_LIMITS.maxCharts) {
            ctx.addIssue({
              code: 'custom',
              path: ['blocks', index],
              message: `at most ${SLACK_CARD_LIMITS.maxCharts} charts per card`
            })
          }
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
  let out = ''
  for (const segment of path) {
    if (typeof segment === 'number') {
      out += `[${segment}]`
    } else {
      const key = String(segment)
      out += out.length === 0 ? key : `.${key}`
    }
  }
  return out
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
