// Optional per-bot UTF-8 byte budget for MEMORY.md (including " · from: " source marks).
// Absent or malformed values read as off so older or broken records never lose the bot.
import * as z from 'zod'
import {
  BOT_MEMORY_INDEX_LINE_CAP,
  countBotMemoryLines,
  parseBotMemoryFacts
} from '../../bot-memory-lines'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { getUtf8ByteLength } from '../../text/utf8-byte-limits'

export const BOT_MEMORY_BUDGET_MIN_BYTES = 1
export const BOT_MEMORY_BUDGET_MAX_BYTES = 10 * 1024 * 1024

export const BotMemoryBudgetBytesSchema = lazyZodSchema(() =>
  z.number().int().min(BOT_MEMORY_BUDGET_MIN_BYTES).max(BOT_MEMORY_BUDGET_MAX_BYTES)
)

export function isValidBotMemoryBudgetBytes(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= BOT_MEMORY_BUDGET_MIN_BYTES &&
    value <= BOT_MEMORY_BUDGET_MAX_BYTES
  )
}

/** Strict base-10 positive integer parser for CLI/RPC inputs; null when invalid. */
export function parseBotMemoryBudgetBytes(raw: string): number | null {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) {
    return null
  }
  const parsed = Number(trimmed)
  return isValidBotMemoryBudgetBytes(parsed) ? parsed : null
}

/** The bot's active byte budget, or null when off/unset or malformed. */
export function botMemoryBudgetBytes(bot: { memoryBudgetBytes?: unknown }): number | null {
  return isValidBotMemoryBudgetBytes(bot.memoryBudgetBytes) ? bot.memoryBudgetBytes : null
}

/** UTF-8 byte length of MEMORY.md, including dates, bullets, newlines, and " · from: " source marks. */
export function botMemoryUtf8Bytes(text: string): number {
  return getUtf8ByteLength(text)
}

export type BotMemoryStatus = {
  botId: string
  name: string
  bytes: number
  lines: number
  facts: number
  lineCap: number
  budgetBytes: number | null
  overBudget: boolean
  overBudgetBytes: number
  remainingBudgetBytes: number | null
  overLineCap: boolean
}

export function botMemoryStatusOf(
  bot: { id: string; name: string; memoryBudgetBytes?: unknown },
  memory: string | null
): BotMemoryStatus {
  const text = memory ?? ''
  const bytes = botMemoryUtf8Bytes(text)
  const lines = countBotMemoryLines(text)
  const facts = parseBotMemoryFacts(text).length
  const budgetBytes = botMemoryBudgetBytes(bot)
  const overBudget = budgetBytes !== null && bytes > budgetBytes
  return {
    botId: bot.id,
    name: bot.name,
    bytes,
    lines,
    facts,
    lineCap: BOT_MEMORY_INDEX_LINE_CAP,
    budgetBytes,
    overBudget,
    overBudgetBytes: overBudget ? bytes - budgetBytes : 0,
    remainingBudgetBytes: budgetBytes === null ? null : Math.max(0, budgetBytes - bytes),
    overLineCap: lines > BOT_MEMORY_INDEX_LINE_CAP
  }
}
