import { z } from 'zod'
import { FEATURE_INTERACTION_IDS } from '../../feature-education/interactions/feature-interaction-catalog'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { AGENT_KIND_VALUES, type AgentKind } from './telemetry-property-schemas'

export const DAILY_USAGE_MAX_COUNT = 1_000_000

export const DAILY_USAGE_SUMMARY_COUNTERS = [
  'native_chat_messages',
  'workspaces_created',
  'mobile_sessions_opened'
] as const

export type DailyUsageSummaryCounter = (typeof DAILY_USAGE_SUMMARY_COUNTERS)[number]

type Underscore<S extends string> = S extends `${infer Head}-${infer Tail}`
  ? `${Head}_${Underscore<Tail>}`
  : S

type AgentStartedKindField = `agent_started_kind_${Underscore<AgentKind>}`

export function agentStartedKindField(kind: AgentKind): AgentStartedKindField {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Underscore<AgentKind> replaces every '-' with '_'.
  return `agent_started_kind_${kind.replaceAll('-', '_')}` as AgentStartedKindField
}

const AGENT_STARTED_KIND_FIELDS: readonly AgentStartedKindField[] =
  AGENT_KIND_VALUES.map(agentStartedKindField)

const optCount = () => z.number().int().positive().max(DAILY_USAGE_MAX_COUNT).optional()

type AgentStartedKindShape = Record<AgentStartedKindField, ReturnType<typeof optCount>>
type FeatureInteractionCountShape = Record<
  (typeof FEATURE_INTERACTION_IDS)[number],
  ReturnType<typeof optCount>
>

export const usageDailySchema = lazyZodSchema(() => {
  const kindEntries = AGENT_STARTED_KIND_FIELDS.map((field) => [field, optCount()])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: AGENT_STARTED_KIND_FIELDS exhaustively maps every AgentKind field to optCount().
  const agentStartedKindShape = Object.fromEntries(kindEntries) as AgentStartedKindShape

  const featureEntries = FEATURE_INTERACTION_IDS.map((id) => [id, optCount()])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FEATURE_INTERACTION_IDS exhaustively maps every FeatureInteractionId to optCount().
  const featureInteractionShape = Object.fromEntries(featureEntries) as FeatureInteractionCountShape

  const featureInteractionsSchema = z
    .strictObject(featureInteractionShape)
    .refine((counts) => Object.keys(counts).length > 0, {
      message: 'feature_interactions must be non-empty when present'
    })
    .optional()

  return z
    .strictObject({
      usage_day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      agent_starts_total: optCount(),
      ...agentStartedKindShape,
      native_chat_messages: optCount(),
      workspaces_created: optCount(),
      mobile_sessions_opened: optCount(),
      feature_interactions: featureInteractionsSchema
    })
    .refine(
      (payload) =>
        payload.agent_starts_total !== undefined ||
        payload.native_chat_messages !== undefined ||
        payload.workspaces_created !== undefined ||
        payload.mobile_sessions_opened !== undefined ||
        payload.feature_interactions !== undefined,
      {
        message: 'usage_daily must contain at least one positive counter'
      }
    )
})

export type UsageDailyProps = z.infer<typeof usageDailySchema>
