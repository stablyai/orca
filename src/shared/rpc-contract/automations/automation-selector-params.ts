import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isTuiAgent } from '../../agent-launch/catalog/tui-agent-config'
import {
  ClientWriteId,
  OptionalBoolean,
  OptionalPositiveInt,
  OptionalString,
  requiredNumber,
  requiredString
} from '../rpc-param-primitives'
import { normalizeExecutionHostId } from '../../execution-host/execution-host'
import { getAutomationScheduleInputError } from '../../automations/scheduling/automation-schedule-parsing'
import {
  MAX_AUTOMATION_PRECHECK_TIMEOUT_SECONDS,
  normalizeAutomationPrecheckTimeoutSeconds
} from '../../automations/launch/automation-precheck'

export const TuiAgent = lazyZodSchema(() =>
  requiredString('Missing provider').refine(isTuiAgent, {
    message: 'Unknown provider'
  })
)

export const AutomationWorkspaceMode = lazyZodSchema(() =>
  z.enum(['existing', 'new_per_run']).optional()
)

export const SetupDecision = lazyZodSchema(() => z.enum(['inherit', 'run', 'skip']).optional())

export const ExecutionHostId = lazyZodSchema(() =>
  requiredString('Missing host id').transform((value, ctx) => {
    const hostId = normalizeExecutionHostId(value)
    if (!hostId) {
      ctx.addIssue({ code: 'custom', message: 'Invalid host id' })
      return z.NEVER
    }
    return hostId
  })
)

export const AutomationSchedule = lazyZodSchema(() =>
  requiredString('Missing trigger').superRefine((value, ctx) => {
    const message = getAutomationScheduleInputError(value)
    if (message) {
      ctx.addIssue({ code: 'custom', message })
    }
  })
)

export const AutomationPrecheck = lazyZodSchema(() =>
  z
    .object({
      command: requiredString('Missing precheck command'),
      timeoutSeconds: OptionalPositiveInt.transform((value) =>
        normalizeAutomationPrecheckTimeoutSeconds(value)
      ).refine((value) => value <= MAX_AUTOMATION_PRECHECK_TIMEOUT_SECONDS, {
        message: 'Precheck timeout is too large'
      })
    })
    .nullable()
    .optional()
)

export const OptionalNullablePlainString = lazyZodSchema(() =>
  z
    .unknown()
    .transform((value) => (value === null || typeof value === 'string' ? value : undefined))
    .pipe(z.union([z.string(), z.null(), z.undefined()]))
    .optional()
)

// A GitHub identity is only usable with both fields present and non-blank.
const GithubIdentityField = lazyZodSchema(() =>
  z.string().refine((value) => value.trim().length > 0, {
    message: 'Required'
  })
)

export const TaskProviderIdentity = lazyZodSchema(() =>
  z
    .discriminatedUnion('provider', [
      z
        .object({
          provider: z.literal('github'),
          // Reject blank identity without trimming: normalization treats it as absent, but parsing must preserve nonblank bytes.
          owner: GithubIdentityField,
          repo: GithubIdentityField,
          host: z.string().optional()
        })
        .passthrough(),
      z
        .object({
          provider: z.literal('gitlab'),
          projectId: z.string().nullable().optional(),
          namespace: z.string().nullable().optional(),
          project: z.string().nullable().optional(),
          webUrl: z.string().nullable().optional()
        })
        .passthrough(),
      z
        .object({
          provider: z.literal('linear'),
          workspaceId: z.string().nullable().optional(),
          workspaceName: z.string().nullable().optional(),
          teamId: z.string().nullable().optional(),
          teamKey: z.string().nullable().optional()
        })
        .passthrough(),
      z
        .object({
          provider: z.literal('jira'),
          siteId: z.string().nullable().optional(),
          siteUrl: z.string().nullable().optional(),
          projectKey: z.string().nullable().optional()
        })
        .passthrough()
    ])
    .optional()
    .nullable()
)

export const TaskSourceContext = lazyZodSchema(() =>
  z
    .object({
      kind: z.literal('task-source'),
      provider: z.enum(['github', 'gitlab', 'linear', 'jira']),
      projectId: requiredString('Missing source project id'),
      hostId: ExecutionHostId,
      projectHostSetupId: OptionalNullablePlainString,
      repoId: OptionalNullablePlainString,
      providerIdentity: TaskProviderIdentity,
      accountLabel: OptionalNullablePlainString
    })
    .optional()
    .nullable()
)

export const WorkspaceRunContext = lazyZodSchema(() =>
  z
    .object({
      kind: z.literal('workspace-run'),
      projectId: requiredString('Missing run project id'),
      hostId: ExecutionHostId,
      projectHostSetupId: requiredString('Missing project host setup id'),
      repoId: requiredString('Missing repo id'),
      path: requiredString('Missing run path')
    })
    .optional()
    .nullable()
)

export const SshTargetGeneration = lazyZodSchema(() =>
  requiredNumber('Missing SSH target generation').refine(
    (value) => Number.isSafeInteger(value) && value >= 1,
    { message: 'Invalid SSH target generation' }
  )
)

export const OwnedSshSelector = lazyZodSchema(() =>
  z.object({
    kind: z.literal('ssh'),
    targetId: requiredString('Missing SSH target id'),
    targetGeneration: SshTargetGeneration
  })
)

/** Orphan is accepted here, unlike a destination: a record with no executable host is still deletable. */
export const OwnerPreconditionSelector = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('self') }),
    OwnedSshSelector,
    z.object({ kind: z.literal('orphan') })
  ])
)

export const DestinationSelector = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [z.object({ kind: z.literal('self') }), OwnedSshSelector])
)

export const ExpectedOwner = lazyZodSchema(() =>
  z.object({ selector: OwnerPreconditionSelector }).optional()
)

export const Destination = lazyZodSchema(() =>
  z.object({ selector: DestinationSelector }).optional()
)

export const ListScopeSelector = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('self') }),
    z.object({
      kind: z.literal('ssh'),
      targetId: requiredString('Missing SSH target id'),
      expectedTargetGeneration: SshTargetGeneration
    }),
    z.object({ kind: z.literal('orphan') })
  ])
)

/** An omitted selector is the legacy request; old clients keep the authority's complete list. */
export const AutomationList = lazyZodSchema(() =>
  z.object({ selector: ListScopeSelector.optional() })
)

export const AutomationId = lazyZodSchema(() =>
  z.object({
    id: requiredString('Missing automation id'),
    expectedOwner: ExpectedOwner
  })
)

export const AutomationRunNow = lazyZodSchema(() =>
  z.object({
    id: requiredString('Missing automation id'),
    expectedOwner: ExpectedOwner,
    callerSessionId: OptionalString,
    clientWriteId: ClientWriteId.optional()
  })
)

/** One stored run, by its automation: what cancel and rerun act on. */
export const AutomationRunRef = lazyZodSchema(() =>
  z.object({
    automationId: requiredString('Missing automation id'),
    runId: requiredString('Missing run id'),
    expectedOwner: ExpectedOwner
  })
)

export const AutomationRunRedeliver = lazyZodSchema(() =>
  z.object({
    automationId: requiredString('Missing automation id'),
    runId: requiredString('Missing run id'),
    expectedOwner: ExpectedOwner,
    /** Required when the run's delivery outcome is 'unknown': the operator confirms after reconciling. */
    confirmUnknown: OptionalBoolean
  })
)

export const AutomationRerun = lazyZodSchema(() =>
  AutomationRunRef.extend({ clientWriteId: ClientWriteId.optional() })
)

export const AutomationRuns = lazyZodSchema(() =>
  z.object({
    automationId: OptionalString,
    expectedOwner: ExpectedOwner,
    limit: OptionalPositiveInt,
    cursor: OptionalString,
    /** Reply with a byte-bounded page of rows whose output is cut to a preview. */
    preview: OptionalBoolean,
    /** With `preview`: leave the saved output out, for a list that never shows it. */
    omitOutput: OptionalBoolean,
    /** Reply with this one full run as `{ run }`; requires `automationId`. */
    runId: OptionalString
  })
)
