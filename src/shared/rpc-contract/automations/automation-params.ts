import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { ChoicePatch, OptionKey } from '../agent-launch/agent-launch-settings-params'
import { AGENT_PERMISSION_CHOICES } from '../../agent-launch/permissions/tui-agent-permission-choice'
import {
  AutomationBotTarget,
  AutomationEventTriggers,
  AutomationOnceParam
} from '../automation-bot-params'
import {
  OptionalBoolean,
  OptionalPlainString,
  OptionalPositiveInt,
  OptionalString,
  requiredNumber,
  requiredString
} from '../rpc-param-primitives'
import { refuseUnknownNamedZone } from './automation-timezone-param'
import {
  AutomationPrecheck,
  AutomationSchedule,
  AutomationWorkspaceMode,
  Destination,
  ExpectedOwner,
  OptionalNullablePlainString,
  SetupDecision,
  TaskSourceContext,
  TuiAgent,
  WorkspaceRunContext
} from './automation-selector-params'

export * from './automation-selector-params'

// Why strict: null or a non-string must fail rather than fall back to "omitted", which preserves.
const ExtraAgentArgs = lazyZodSchema(() =>
  z.string({ message: 'Extra agent arguments must be text.' }).optional()
)

export const AutomationCanonicalLaunchSetup = lazyZodSchema(() =>
  z.strictObject({
    surface: z.enum(['chat', 'terminal']).optional(),
    extraAgentArgs: z.string().optional(),
    launchPreferences: ChoicePatch.extend({
      permissionMode: z.enum(AGENT_PERMISSION_CHOICES).optional()
    }).optional(),
    agentArgs: z
      .string()
      .refine((value) => !value.includes('\0'))
      .nullable()
      .optional()
  })
)

export const AutomationLaunchSetupPatch = lazyZodSchema(() =>
  z
    .strictObject({
      surface: z.enum(['chat', 'terminal']).optional(),
      choices: ChoicePatch.optional(),
      arguments: z
        .discriminatedUnion('kind', [
          z.strictObject({ kind: z.literal('legacy-extras'), value: z.string() }),
          z.strictObject({
            kind: z.literal('value'),
            value: z.string().refine((value) => !value.includes('\0'))
          }),
          z.strictObject({ kind: z.literal('empty') }),
          z.strictObject({ kind: z.literal('inherit') })
        ])
        .optional(),
      sources: z
        .strictObject({
          arguments: z
            .discriminatedUnion('kind', [
              z.strictObject({
                kind: z.literal('value'),
                value: z.string().refine((value) => !value.includes('\0'))
              }),
              z.strictObject({ kind: z.literal('empty') }),
              z.strictObject({ kind: z.literal('inherit') })
            ])
            .optional(),
          legacyArguments: z.string().optional(),
          extraAgentArgs: z.string().optional(),
          retiredChoices: z
            .array(
              z
                .string()
                .refine(
                  (key) =>
                    key === 'model' ||
                    key === 'permissionMode' ||
                    (key.startsWith('options.') && OptionKey.safeParse(key.slice(8)).success)
                )
            )
            .optional()
        })
        .optional(),
      copy: AutomationCanonicalLaunchSetup.optional()
    })
    .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
      message: 'Choose an automation launch change.'
    })
)

export const AutomationCreate = lazyZodSchema(() =>
  z
    .object({
      creationKey: OptionalString,
      name: requiredString('Missing automation name'),
      prompt: requiredString('Missing automation prompt'),
      precheck: AutomationPrecheck,
      agentId: TuiAgent,
      extraAgentArgs: ExtraAgentArgs,
      launchSetupPatch: AutomationLaunchSetupPatch.optional(),
      runContext: WorkspaceRunContext,
      sourceContext: TaskSourceContext,
      bot: AutomationBotTarget.optional(),
      on: AutomationEventTriggers,
      once: AutomationOnceParam,
      repo: OptionalString,
      workspace: OptionalString,
      workspaceMode: AutomationWorkspaceMode,
      baseBranch: OptionalPlainString,
      setupDecision: SetupDecision,
      setupTrustHash: z.string().max(128).optional(),
      reuseSession: OptionalBoolean,
      timezone: OptionalString,
      timezoneExplicit: OptionalBoolean,
      rrule: AutomationSchedule,
      dtstart: requiredNumber('Missing trigger start time'),
      enabled: OptionalBoolean,
      missedRunGraceMinutes: OptionalPositiveInt,
      destination: Destination,
      // The native chat whose agent ran the command, to show the saved automation there.
      callerSessionId: OptionalString,
      // The default target (also a wait's plain `chat`) can bind to the bot's calling chat.
      runsInDefault: z.literal(true).optional(),
      // What a CLI from before runsInDefault sends for a wait given no --runs-in.
      waitInCallerChat: z.literal(true).optional()
    })
    .superRefine(refuseUnknownNamedZone)
)

export const AutomationUpdateFields = lazyZodSchema(() =>
  z
    .object({
      name: OptionalString,
      prompt: OptionalString,
      precheck: AutomationPrecheck,
      agentId: TuiAgent.optional(),
      extraAgentArgs: ExtraAgentArgs,
      launchSetupPatch: AutomationLaunchSetupPatch.optional(),
      runContext: WorkspaceRunContext,
      sourceContext: TaskSourceContext,
      bot: AutomationBotTarget.optional(),
      on: AutomationEventTriggers,
      once: AutomationOnceParam,
      repo: OptionalString,
      workspace: OptionalString,
      workspaceMode: AutomationWorkspaceMode,
      // Why: update patches distinguish omitted from null so callers can clear a saved base branch.
      baseBranch: OptionalNullablePlainString,
      setupDecision: SetupDecision,
      setupTrustHash: z.string().max(128).optional(),
      reuseSession: OptionalBoolean,
      timezone: OptionalString,
      timezoneExplicit: OptionalBoolean,
      rrule: AutomationSchedule.optional(),
      dtstart: requiredNumber('Missing trigger start time').optional(),
      enabled: OptionalBoolean,
      missedRunGraceMinutes: OptionalPositiveInt
    })
    .superRefine(refuseUnknownNamedZone)
)

export const AutomationUpdate = lazyZodSchema(() =>
  z.object({
    id: requiredString('Missing automation id'),
    updates: AutomationUpdateFields,
    expectedOwner: ExpectedOwner,
    destination: Destination,
    callerSessionId: OptionalString,
    // An edit relying on the current new-per-run mode is refused if the stored mode changed first.
    expectedWorkspaceMode: z.literal('new_per_run').optional()
  })
)

const SavedCardHost = lazyZodSchema(() =>
  z.object({
    environmentId: OptionalString,
    installationId: OptionalString,
    label: OptionalString,
    botName: OptionalString
  })
)

const SavedCardTrigger = lazyZodSchema(() =>
  z.object({
    id: requiredString('Missing trigger id'),
    source: z.enum(['slack', 'github', 'linear', 'webhook', 'gmail', 'calendar']),
    event: requiredString('Missing trigger event'),
    in: z.array(z.string()).optional(),
    subject: OptionalString,
    names: z.record(z.string(), z.string()).optional()
  })
)

/** Records a saved-automation card into a local chat after a CLI save targeted a paired remote host. */
export const AutomationRecordSavedCard = lazyZodSchema(() =>
  z.object({
    callerSessionId: requiredString('Missing caller session id'),
    change: z.enum(['created', 'updated']),
    automation: z.object({
      id: requiredString('Missing automation id'),
      name: z.string(),
      enabled: z.boolean(),
      nextRunAt: z.number(),
      updatedAt: z.number(),
      dtstart: z.number(),
      rrule: z.string(),
      workspaceId: z.string().nullable(),
      on: z.array(SavedCardTrigger).optional(),
      bot: z.object({ botId: requiredString('Missing bot id') }).optional(),
      once: AutomationOnceParam
    }),
    resultsTo: z
      .union([
        z.enum(['chat', 'thread', 'none', 'owner']),
        z.object({ channel: z.string(), ref: OptionalString, label: OptionalString }),
        z.object({ linearIssue: z.string(), ref: OptionalString, label: OptionalString })
      ])
      .optional(),
    agentSetup: z
      .object({
        agent: z.string(),
        launch: z
          .object({
            model: OptionalString,
            options: z.record(z.string(), z.string()).optional()
          })
          .optional()
      })
      .optional(),
    host: SavedCardHost
  })
)
