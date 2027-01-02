// Persisted per-(appId, chatId) Feishu/Lark group main-chat regex trigger rules and atomic updates.
import * as z from 'zod'
import { createNonSecureContextUuid } from '../identifiers/non-secure-context-uuid'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  LARK_GROUP_REGEX_MAX_PATTERN_LENGTH,
  matchesLarkGroupRegex,
  validateLarkGroupRegexPattern,
  type LarkGroupRegexErrorCode
} from './lark-group-regex-matcher'

export const LARK_GROUP_REGEX_MAX_RULES = 100
// Fits composite self-hosted keys (`cli_<16hex>@<host>~<port>`, aligned with BotLarkAppId max 256).
const LARK_GROUP_REGEX_APP_ID_MAX_LENGTH = 256
export const LARK_GROUP_REGEX_CHAT_ID_MAX_LENGTH = 128
export const LARK_GROUP_REGEX_CHAT_NAME_MAX_LENGTH = 120

export const LARK_GROUP_REGEX_ERROR_PREFIX = 'lark_group_regex_' as const

export type LarkGroupRegexUpdateErrorCode =
  | `${typeof LARK_GROUP_REGEX_ERROR_PREFIX}${LarkGroupRegexErrorCode}`
  | `${typeof LARK_GROUP_REGEX_ERROR_PREFIX}rules_limit`
  | `${typeof LARK_GROUP_REGEX_ERROR_PREFIX}app_not_linked`
  | `${typeof LARK_GROUP_REGEX_ERROR_PREFIX}rule_exists`
  | `${typeof LARK_GROUP_REGEX_ERROR_PREFIX}rule_not_found`
  | `${typeof LARK_GROUP_REGEX_ERROR_PREFIX}rule_changed`

export const larkGroupRegexErrorCode = (
  code:
    | LarkGroupRegexErrorCode
    | 'rules_limit'
    | 'app_not_linked'
    | 'rule_exists'
    | 'rule_not_found'
    | 'rule_changed'
): LarkGroupRegexUpdateErrorCode => `${LARK_GROUP_REGEX_ERROR_PREFIX}${code}`

const newLarkGroupRegexRuleId = (): string => createNonSecureContextUuid()

const nonBlankId = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(
      (value) => !/[\s\p{Cc}]/u.test(value),
      'Identifier cannot contain whitespace or control characters'
    )

/** One persisted per-group main-chat regex trigger on a bot's Feishu/Lark app. */
export const LarkGroupRegexTriggerRuleSchema = lazyZodSchema(() =>
  z.object({
    appId: nonBlankId(LARK_GROUP_REGEX_APP_ID_MAX_LENGTH),
    chatId: nonBlankId(LARK_GROUP_REGEX_CHAT_ID_MAX_LENGTH),
    chatName: z.string().trim().max(LARK_GROUP_REGEX_CHAT_NAME_MAX_LENGTH).optional(),
    ruleId: nonBlankId(64).optional(),
    enabled: z.boolean(),
    pattern: z.string().max(LARK_GROUP_REGEX_MAX_PATTERN_LENGTH)
  })
)

export type LarkGroupRegexTriggerRule = z.infer<typeof LarkGroupRegexTriggerRuleSchema>

/** Atomic host mutation: `rule: null` clears `(appId, chatId)`, partial updates preserve omitted fields and guard stale edits/adds/clears. */
export const LarkGroupRegexTriggerUpdateSchema = lazyZodSchema(() =>
  z.object({
    appId: nonBlankId(LARK_GROUP_REGEX_APP_ID_MAX_LENGTH),
    chatId: nonBlankId(LARK_GROUP_REGEX_CHAT_ID_MAX_LENGTH),
    chatName: z.string().trim().max(LARK_GROUP_REGEX_CHAT_NAME_MAX_LENGTH).optional(),
    expectedRuleId: nonBlankId(64).optional(),
    expectedPattern: z.string().optional(),
    expectUnversionedRule: z.boolean().optional(),
    rule: z
      .object({
        enabled: z.boolean().optional(),
        pattern: z.string().optional(),
        ruleId: nonBlankId(64).optional(),
        requireAbsent: z.boolean().optional(),
        requireExisting: z.boolean().optional(),
        expectedRuleId: nonBlankId(64).optional(),
        expectedPattern: z.string().optional(),
        expectUnversionedRule: z.boolean().optional()
      })
      .refine(
        (value) => value.enabled !== undefined || value.pattern !== undefined,
        'Rule update must specify enabled or pattern'
      )
      .nullable()
  })
)

export type LarkGroupRegexTriggerUpdate = z.infer<typeof LarkGroupRegexTriggerUpdateSchema>

type BotWithLarkRegexRules = {
  larkApps?: readonly { appId: string }[]
  larkGroupRegexTriggers?: readonly LarkGroupRegexTriggerRule[]
}

export function larkGroupRegexRulesForApp(
  bot: Pick<BotWithLarkRegexRules, 'larkGroupRegexTriggers'>,
  appId: string
): LarkGroupRegexTriggerRule[] {
  return (bot.larkGroupRegexTriggers ?? []).filter((rule) => rule.appId === appId)
}

export function findLarkGroupRegexRule(
  bot: Pick<BotWithLarkRegexRules, 'larkGroupRegexTriggers'>,
  appId: string,
  chatId: string
): LarkGroupRegexTriggerRule | null {
  return (
    bot.larkGroupRegexTriggers?.find((rule) => rule.appId === appId && rule.chatId === chatId) ??
    null
  )
}

export function findEnabledLarkGroupRegexRule(
  bot: Pick<BotWithLarkRegexRules, 'larkGroupRegexTriggers'>,
  appId: string,
  chatId: string
): LarkGroupRegexTriggerRule | null {
  const rule = findLarkGroupRegexRule(bot, appId, chatId)
  return rule?.enabled ? rule : null
}

/** True iff `(appId, chatId)` has an enabled valid regex rule on `bot` that matches `text`. */
export function matchesBotLarkGroupRegex(
  bot: Pick<BotWithLarkRegexRules, 'larkGroupRegexTriggers'>,
  appId: string,
  chatId: string,
  text: string
): boolean {
  const rule = findEnabledLarkGroupRegexRule(bot, appId, chatId)
  return rule !== null && matchesLarkGroupRegex(rule.pattern, text)
}

/** Drops regex rules belonging to Feishu/Lark apps no longer connected to the bot. */
export function pruneLarkGroupRegexRules(
  rules: readonly LarkGroupRegexTriggerRule[] | undefined,
  validAppIds: ReadonlySet<string>
): LarkGroupRegexTriggerRule[] | undefined {
  if (!rules || rules.length === 0) {
    return undefined
  }
  const kept = rules.filter((rule) => validAppIds.has(rule.appId))
  return kept.length > 0 ? kept : undefined
}

export type ApplyLarkGroupRegexResult =
  | { readonly ok: true; readonly rules: LarkGroupRegexTriggerRule[] | undefined }
  | { readonly ok: false; readonly error: LarkGroupRegexUpdateErrorCode }

function applyRuleClear(
  current: readonly LarkGroupRegexTriggerRule[],
  idx: number,
  update: LarkGroupRegexTriggerUpdate
): ApplyLarkGroupRegexResult {
  if (idx === -1) {
    return { ok: true, rules: current.length > 0 ? [...current] : undefined }
  }
  const existing = current[idx]!
  const mismatched =
    (update.expectedRuleId !== undefined && existing.ruleId !== update.expectedRuleId) ||
    (update.expectUnversionedRule && existing.ruleId !== undefined) ||
    (update.expectedPattern !== undefined && existing.pattern !== update.expectedPattern)
  if (mismatched) {
    return { ok: false, error: larkGroupRegexErrorCode('rule_changed') }
  }
  const next = current.filter((_, i) => i !== idx)
  return { ok: true, rules: next.length > 0 ? next : undefined }
}

function checkRuleUpdateGuards(
  existing: LarkGroupRegexTriggerRule | null,
  update: LarkGroupRegexTriggerUpdate,
  rule: NonNullable<LarkGroupRegexTriggerUpdate['rule']>
): LarkGroupRegexUpdateErrorCode | null {
  const expectedRuleId = rule.expectedRuleId ?? update.expectedRuleId
  const expectedPattern = rule.expectedPattern ?? update.expectedPattern
  const expectUnversioned = rule.expectUnversionedRule ?? update.expectUnversionedRule
  if (!existing) {
    const needsExisting =
      rule.requireExisting ||
      expectedRuleId !== undefined ||
      expectedPattern !== undefined ||
      expectUnversioned ||
      rule.enabled === undefined ||
      rule.pattern === undefined
    return needsExisting ? larkGroupRegexErrorCode('rule_not_found') : null
  }
  if (rule.requireAbsent) {
    return larkGroupRegexErrorCode('rule_exists')
  }
  if (
    (expectedRuleId !== undefined && existing.ruleId !== expectedRuleId) ||
    (expectUnversioned && existing.ruleId !== undefined)
  ) {
    return larkGroupRegexErrorCode('rule_not_found')
  }
  if (expectedPattern !== undefined && existing.pattern !== expectedPattern) {
    return larkGroupRegexErrorCode('rule_changed')
  }
  return null
}

/** Validates and merges a single `(appId, chatId)` regex rule change onto the current bot state. */
export function applyLarkGroupRegexTriggerUpdate(
  bot: BotWithLarkRegexRules,
  update: LarkGroupRegexTriggerUpdate,
  options: { requireLinkedApp?: boolean } = {}
): ApplyLarkGroupRegexResult {
  const current = bot.larkGroupRegexTriggers ?? []
  const idx = current.findIndex(
    (entry) => entry.appId === update.appId && entry.chatId === update.chatId
  )
  if (update.rule === null) {
    return applyRuleClear(current, idx, update)
  }
  if (options.requireLinkedApp && !(bot.larkApps ?? []).some((app) => app.appId === update.appId)) {
    return { ok: false, error: larkGroupRegexErrorCode('app_not_linked') }
  }
  const existing = idx === -1 ? null : current[idx]!
  const guardError = checkRuleUpdateGuards(existing, update, update.rule)
  if (guardError) {
    return { ok: false, error: guardError }
  }
  let pattern = existing ? existing.pattern : ''
  if (update.rule.pattern !== undefined) {
    const validated = validateLarkGroupRegexPattern(update.rule.pattern)
    if (!validated.ok) {
      return { ok: false, error: larkGroupRegexErrorCode(validated.code) }
    }
    pattern = validated.pattern
  }
  if (!existing && current.length >= LARK_GROUP_REGEX_MAX_RULES) {
    return { ok: false, error: larkGroupRegexErrorCode('rules_limit') }
  }
  const chatName = update.chatName?.trim() || existing?.chatName
  const ruleId = existing ? existing.ruleId : (update.rule.ruleId ?? newLarkGroupRegexRuleId())
  const entry: LarkGroupRegexTriggerRule = {
    appId: update.appId,
    chatId: update.chatId,
    ...(chatName ? { chatName } : {}),
    ...(ruleId ? { ruleId } : {}),
    enabled: update.rule.enabled ?? existing!.enabled,
    pattern
  }
  const next = idx === -1 ? [...current, entry] : current.map((row, i) => (i === idx ? entry : row))
  return { ok: true, rules: next }
}

/** Applies app pruning and an optional atomic regex trigger edit in place on a draft bot record. */
export function syncBotLarkGroupRegexTriggers<
  T extends { larkApps?: { appId: string }[]; larkGroupRegexTriggers?: LarkGroupRegexTriggerRule[] }
>(next: T, larkAppsUpdated: boolean, update?: LarkGroupRegexTriggerUpdate): void {
  if (larkAppsUpdated && next.larkApps) {
    const kept = pruneLarkGroupRegexRules(
      next.larkGroupRegexTriggers,
      new Set(next.larkApps.map((app) => app.appId))
    )
    if (kept) {
      next.larkGroupRegexTriggers = kept
    } else {
      delete next.larkGroupRegexTriggers
    }
  }
  if (!update) {
    return
  }
  const applied = applyLarkGroupRegexTriggerUpdate(next, update)
  if (!applied.ok) {
    throw new Error(applied.error)
  }
  if (applied.rules) {
    next.larkGroupRegexTriggers = applied.rules
  } else {
    delete next.larkGroupRegexTriggers
  }
}
