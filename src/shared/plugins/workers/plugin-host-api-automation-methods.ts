import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { getAutomationScheduleInputError } from '../../automations/scheduling/automation-schedule-parsing'
import { isKnownTimeZone } from '../../automations/scheduling/automation-schedule-calendar'
import {
  PLUGIN_HOST_ID_MAX_LENGTH,
  PLUGIN_HOST_TEXT_MAX_LENGTH,
  isPluginPlainLine,
  pluginAgentSchema,
  pluginLabelNameSchema,
  pluginWorkspaceIdSchema
} from './plugin-host-api-workspace-methods'
import { pluginBotAttributionSchema } from './plugin-host-api-bot'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

/** Host API 1.8: the person's automations on this Orca, as `orca automations` reads and writes
 *  them. Plugin-created ones record the plugin, which Orca's Automations page shows. */

export const PLUGIN_AUTOMATION_LIST_LIMIT = 200
export const PLUGIN_AUTOMATION_PROMPT_MAX = 16_384
export const PLUGIN_AUTOMATION_SCHEDULE_MAX = 2048
const ID_MAX = PLUGIN_HOST_ID_MAX_LENGTH

const automationId = lazyZodSchema(() => z.string().min(1).max(ID_MAX))
const prompt = lazyZodSchema(() =>
  z
    .string()
    .max(PLUGIN_AUTOMATION_PROMPT_MAX)
    .refine((text) => text.trim().length > 0, 'prompt must not be blank')
)
/** An RRULE such as `FREQ=DAILY;BYHOUR=9;BYMINUTE=0`, or a five-field cron expression. */
const schedule = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(PLUGIN_AUTOMATION_SCHEDULE_MAX)
    .superRefine((value, ctx) => {
      const message = getAutomationScheduleInputError(
        value,
        'schedule must be an RRULE or a cron expression.'
      )
      if (message) {
        ctx.addIssue({ code: 'custom', message })
      }
    })
)
/** An IANA time zone such as `Europe/Berlin`; Orca's own when absent. */
const timezone = lazyZodSchema(() =>
  z.string().min(1).max(64).refine(isKnownTimeZone, 'unknown time zone')
)

const automationListParams = lazyZodSchema(() => z.strictObject({}).optional())
const automationRow = lazyZodSchema(() =>
  z.object({
    id: automationId,
    name: z.string().max(512),
    agent: z.string().max(64),
    /** Cut to 4096 characters; `promptTruncated` says when. */
    prompt: z.string().max(PLUGIN_HOST_TEXT_MAX_LENGTH),
    promptTruncated: z.boolean(),
    /** Its project, as `project.list` gives its id. */
    projectId: z.string().max(ID_MAX).nullable(),
    /** The host its runs use; null for this machine on automations that record none. */
    hostId: z.string().max(ID_MAX).nullable(),
    /** The workspace each run uses, as `workspace.list` gives its id; null for `new-per-run`. */
    workspaceId: z.string().max(ID_MAX).nullable(),
    /** `new-per-run`: each run creates a workspace in the project. */
    workspaceMode: z.enum(['existing', 'new-per-run']),
    /** Whole, as Orca runs it; null for a stored schedule longer than any Orca accepts now. */
    schedule: z.string().max(PLUGIN_AUTOMATION_SCHEDULE_MAX).nullable(),
    timezone: z.string().max(64),
    enabled: z.boolean(),
    /** Milliseconds since the epoch; null when it will not run (paused). */
    nextRunAt: z.number().finite().nullable(),
    lastRunAt: z.number().finite().nullable(),
    /** This plugin created it, so it may change or delete it without asking. */
    createdByThisPlugin: z.boolean(),
    /** The bot this automation runs as, or null for a person's automation. Absent on older hosts. */
    bot: pluginBotAttributionSchema.nullable().optional()
  })
)
const automationListResult = lazyZodSchema(() =>
  z.object({
    automations: z.array(automationRow).max(PLUGIN_AUTOMATION_LIST_LIMIT),
    /** More automations exist than the list holds. */
    truncated: z.boolean()
  })
)

const automationCreateParams = lazyZodSchema(() =>
  z
    .strictObject({
      name: pluginLabelNameSchema,
      /** What the agent is asked each run. */
      prompt,
      agent: pluginAgentSchema,
      /** Each run creates a workspace in this project (`project.list` id); give this or `workspaceId`. */
      projectId: z.string().min(1).max(ID_MAX).optional(),
      /** With `projectId`: the host, as `project.list` gives it; needed only when two hosts have it. */
      hostId: z.string().min(1).max(ID_MAX).optional(),
      /** Each run uses this workspace (`workspace.list` id), which also names its host. */
      workspaceId: pluginWorkspaceIdSchema.optional(),
      schedule,
      timezone: timezone.optional(),
      /** Default true. */
      enabled: z.boolean().optional(),
      /** Makes a retry safe: a second create with the same key from this plugin answers the first
       *  automation instead of making another. Keys are this plugin's own. */
      creationKey: z
        .string()
        .min(1)
        .max(128)
        .refine(isPluginPlainLine, 'creationKey must be plain text')
        .optional()
    })
    .refine(
      (params) => (params.projectId === undefined) !== (params.workspaceId === undefined),
      'give exactly one of projectId and workspaceId'
    )
    .refine((params) => params.hostId === undefined || params.projectId !== undefined, {
      message: 'hostId goes with projectId',
      path: ['hostId']
    })
)
const automationCreateResult = lazyZodSchema(() => z.object({ automationId }))

/** Why nothing changed: `cancelled`, the person said no; `consent-unavailable`, nobody could be
 *  asked (Orca's window is hidden, or headless); `changed`, the automation changed while they
 *  were asked, so their answer was about something else. Absent when it changed. */
const refusal = lazyZodSchema(() =>
  z.enum(['cancelled', 'consent-unavailable', 'changed']).optional()
)
const automationUpdateParams = lazyZodSchema(() =>
  z
    .strictObject({
      automationId,
      name: pluginLabelNameSchema.optional(),
      prompt: prompt.optional(),
      schedule: schedule.optional(),
      timezone: timezone.optional(),
      enabled: z.boolean().optional()
    })
    .refine(
      (params) =>
        Object.entries(params).some(
          ([key, value]) => key !== 'automationId' && value !== undefined
        ),
      'nothing to change'
    )
)
const automationUpdateResult = lazyZodSchema(() =>
  z.object({ updated: z.boolean(), reason: refusal })
)
const automationDeleteParams = lazyZodSchema(() => z.strictObject({ automationId }))
const automationDeleteResult = lazyZodSchema(() =>
  z.object({ deleted: z.boolean(), reason: refusal })
)

const CONFIRMS =
  'Orca first asks the person about an automation this plugin did not create (or created before it was removed or disabled); if they decline or cannot be asked, or it changes while they are asked, nothing changes and `reason` says why.'

export const PLUGIN_AUTOMATION_API = {
  'automation.list': spec({
    summary:
      "Lists the automations this Orca schedules, at most 200, with each one's prompt cut to 4096 characters.",
    since: 8,
    scope: 'any-workspace',
    capability: 'automation:read',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: automationListParams,
    result: automationListResult
  }),
  'automation.create': spec({
    summary:
      "Creates an automation that starts `agent` with `prompt` on `schedule`, even when the plugin is not running, with the person's settings for that agent; Orca's Automations page shows it as created by the plugin.",
    since: 8,
    scope: 'any-workspace',
    capability: 'automation:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: automationCreateParams,
    result: automationCreateResult
  }),
  'automation.update': spec({
    summary: `Changes an automation's name, prompt, schedule, time zone or whether it is enabled. ${CONFIRMS} Orca also asks before a new prompt or schedule, or resuming, for any automation whose runs use extra agent settings the person chose.`,
    since: 8,
    scope: 'any-workspace',
    capability: 'automation:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: automationUpdateParams,
    result: automationUpdateResult
  }),
  'automation.delete': spec({
    summary: `Deletes an automation. ${CONFIRMS}`,
    since: 8,
    scope: 'any-workspace',
    capability: 'automation:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: automationDeleteParams,
    result: automationDeleteResult
  })
}
