import { CODEX_PROFILE_HOME_BINDING_OPTION_ID } from '../../agent-launch/startup/codex-profile'
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isValidTerminalTabId } from '../../workspace-layout/terminal-surfaces/terminal-tab-id'
import {
  RESUMABLE_TUI_AGENTS,
  hasUnsafeProviderSessionIdChars
} from '../../agent-session/lifecycle/agent-session-resume'
import { getAgentResumeArgv } from '../../agent-launch/startup/agent-resume-argv'
import { AGENT_EFFORT_LEVEL } from '../../agent-launch/choices/agent-effort-level'
import {
  MAX_PROVIDER_SESSION_MODEL_LENGTH,
  PROVIDER_SESSION_MODEL
} from '../../agent-session/lifecycle/resume/provider-session-live-settings'
import {
  parseAgentSessionOperationTimestamp,
  type RuntimeCreateAgentSessionRequest,
  type RuntimeEnsureAgentSessionRequest
} from '../../agent-session/lifecycle/operations/agent-session-host-authority'
import { isTuiAgent } from '../../agent-launch/catalog/tui-agent-config'
import { RESTORE_SPAWN_INTENTS } from '../../terminal/pty/admission/spawn-admission-contract'
import { AgentLaunchAccountEnv } from '../../agent-launch/startup/agent-launch-account-env'

export const MAX_WORKTREE_SELECTOR_LENGTH = 32_768

export const MAX_TRANSCRIPT_PATH_BYTES = 16 * 1024

export const MAX_PROMPT_BYTES = 256 * 1024

export const MAX_AGENT_ARGS_BYTES = 16 * 1024

export const MAX_LAUNCH_PREFERENCE_LENGTH = 512

export const StrictNonEmptyString = (max: number, message: string) =>
  z
    .string()
    .min(1, message)
    .max(max, message)
    .refine((value) => value === value.trim(), `${message}; surrounding whitespace is invalid`)

export const WorktreeSelector = StrictNonEmptyString(
  MAX_WORKTREE_SELECTOR_LENGTH,
  'Invalid worktree selector'
)

export const Presentation = lazyZodSchema(() => z.enum(['background', 'focused']))

/** A caller-chosen terminal tab id; the length bound is the one the PTY spawn reservation keys on. */
export const TerminalTabIdParam = lazyZodSchema(() =>
  z.string().min(1).max(512).refine(isValidTerminalTabId, 'Invalid terminal tab ID')
)

export const Placement = lazyZodSchema(() =>
  z
    .object({
      tabId: TerminalTabIdParam.optional(),
      leafId: z.string().min(1).max(128).optional()
    })
    .strict()
    .refine((value) => value.tabId !== undefined || value.leafId !== undefined, {
      message: 'Placement must include a tab or leaf ID'
    })
)

export const LaunchPreferences = lazyZodSchema(() =>
  z
    .object({
      model: StrictNonEmptyString(
        MAX_LAUNCH_PREFERENCE_LENGTH,
        'Invalid model preference'
      ).optional(),
      effort: StrictNonEmptyString(
        MAX_LAUNCH_PREFERENCE_LENGTH,
        'Invalid effort preference'
      ).optional(),
      mode: StrictNonEmptyString(
        MAX_LAUNCH_PREFERENCE_LENGTH,
        'Invalid mode preference'
      ).optional(),
      profile: StrictNonEmptyString(
        MAX_LAUNCH_PREFERENCE_LENGTH,
        'Invalid profile preference'
      ).optional(),
      profileHomeBinding: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional()
    })
    .strict()
)

export const PromptDelivery = lazyZodSchema(() => z.enum(['auto-submit', 'draft']))

/** Sent only to hosts advertising `terminal.spawn-intent.v1`; presence opts into deferral. */
export const SpawnIntentParam = lazyZodSchema(() => z.enum(RESTORE_SPAWN_INTENTS))

export const AgentArgs = lazyZodSchema(() =>
  z
    .string()
    .refine(
      (value) => Buffer.byteLength(value, 'utf8') <= MAX_AGENT_ARGS_BYTES,
      'Agent arguments are too large'
    )
    .nullable()
)

export const OmpResumeFilePath = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .refine((value) => value === value.trim(), 'Invalid OMP resume path')
    .refine(
      (value) =>
        !hasUnsafeProviderSessionIdChars(value) &&
        Buffer.byteLength(value, 'utf8') <= MAX_TRANSCRIPT_PATH_BYTES,
      'Invalid OMP resume path'
    )
)

export const ProviderSession = lazyZodSchema(() =>
  z
    .object({
      key: z.enum(['session_id', 'conversation_id']),
      id: StrictNonEmptyString(512, 'Invalid provider session ID').refine(
        (value) => !value.startsWith('-') && !hasUnsafeProviderSessionIdChars(value),
        'Invalid provider session ID'
      ),
      transcriptPath: z
        .string()
        .min(1)
        .refine((value) => value === value.trim(), 'Invalid transcript path')
        .refine(
          (value) =>
            !hasUnsafeProviderSessionIdChars(value) &&
            Buffer.byteLength(value, 'utf8') <= MAX_TRANSCRIPT_PATH_BYTES,
          'Invalid transcript path'
        )
        .optional(),
      model: z
        .string()
        .max(MAX_PROVIDER_SESSION_MODEL_LENGTH)
        .regex(PROVIDER_SESSION_MODEL, 'Invalid provider session model')
        .optional(),
      effort: z.string().regex(AGENT_EFFORT_LEVEL, 'Invalid effort level').optional()
    })
    .strict()
)

export const TerminalColorQueryReplyColorsParam = lazyZodSchema(() =>
  z.object({
    foreground: z.string().max(128).optional(),
    background: z.string().max(128).optional()
  })
)

/** The host reads sessionOptions in place of launchPreferences, so a profile sent only in
 *  launchPreferences next to sessionOptions would start Codex without it. */
export function assertLaunchProfileInSessionOptions(
  sessionOptions: Record<string, string> | undefined,
  launchPreferences: { profile?: string; profileHomeBinding?: string } | undefined,
  context: z.RefinementCtx,
  field: 'sessionOptions' | 'startupSessionOptions' = 'sessionOptions'
): void {
  if (
    launchPreferences?.profileHomeBinding !== undefined &&
    sessionOptions !== undefined &&
    sessionOptions[CODEX_PROFILE_HOME_BINDING_OPTION_ID] !== launchPreferences.profileHomeBinding
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: [field],
      message: `With ${field}, the Codex profile binding goes in ${field}.codexProfileHomeBinding.`
    })
  }
  if (
    launchPreferences?.profile !== undefined &&
    sessionOptions !== undefined &&
    sessionOptions.profile !== launchPreferences.profile
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: [field],
      message: `With ${field}, the Codex profile goes in ${field}.profile.`
    })
  }
}

export const AutomaticEnsure = lazyZodSchema(() =>
  z
    .object({
      kind: z.literal('automatic'),
      sleepingCheckpointId: z
        .string()
        .min(32)
        .max(128)
        .regex(/^[A-Za-z0-9_-]+$/),
      presentation: Presentation.optional()
    })
    .strict()
)

export const ExplicitEnsure = lazyZodSchema(() =>
  z
    .object({
      kind: z.literal('explicit'),
      resumeOrigin: z.literal('saved').optional(),
      /** The pane a saved restore resumes; `placement` names the pane it opens in. */
      restoreSourcePaneKey: z.string().min(1).max(300).optional(),
      worktree: WorktreeSelector,
      agent: z.enum(RESUMABLE_TUI_AGENTS),
      providerSession: ProviderSession,
      ompResumeFilePath: OmpResumeFilePath.optional(),
      terminalKittyKeyboardProtocol: z.boolean().optional(),
      agentArgs: AgentArgs.optional(),
      launchPreferences: LaunchPreferences.optional(),
      presentation: Presentation.optional(),
      placement: Placement.optional(),
      spawnIntent: SpawnIntentParam.optional(),
      /** Sent only to hosts advertising `agent-session.account-env.v1`; outside replay identity. */
      accountEnv: AgentLaunchAccountEnv.optional(),
      /** Sent only to hosts advertising `agent-session.theme-params.v1`; outside replay identity. */
      terminalColorQueryReplies: TerminalColorQueryReplyColorsParam.optional(),
      terminalViewAttributes: z.unknown().optional()
    })
    .strict()
    .superRefine((value, context) => {
      if (value.ompResumeFilePath !== undefined && value.agent !== 'omp') {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['ompResumeFilePath'],
          message: 'OMP resume path requires the OMP agent'
        })
      }
      if (
        getAgentResumeArgv(value.agent, value.providerSession, value.ompResumeFilePath) === null
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['providerSession'],
          message: 'Provider session is not resumable for this agent'
        })
      }
    })
)

export const EnsureAgentSessionParams: z.ZodType<RuntimeEnsureAgentSessionRequest> = lazyZodSchema(
  () => z.discriminatedUnion('kind', [AutomaticEnsure, ExplicitEnsure])
)

export const CreateAgentSessionParams: z.ZodType<RuntimeCreateAgentSessionRequest> = lazyZodSchema(
  () =>
    z
      .object({
        terminalKittyKeyboardProtocol: z.boolean().optional(),
        clientOperationId: z
          .string()
          .refine(
            (value) => parseAgentSessionOperationTimestamp(value) !== null,
            'Invalid agent operation ID'
          ),
        worktree: WorktreeSelector,
        agent: z.string().refine(isTuiAgent, 'Unknown agent preset'),
        prompt: z
          .string()
          .refine(
            (value) => Buffer.byteLength(value, 'utf8') <= MAX_PROMPT_BYTES,
            'Prompt is too large'
          )
          .optional(),
        promptDelivery: PromptDelivery.optional(),
        agentArgs: AgentArgs.optional(),
        sessionOptions: z.record(z.string(), z.string()).optional(),
        extraAgentArgs: z.string().optional(),
        launchPreferences: LaunchPreferences.optional(),
        startupCwd: z.string().min(1).max(MAX_WORKTREE_SELECTOR_LENGTH).optional(),
        trustWorktreeId: WorktreeSelector.optional(),
        presentation: Presentation.optional(),
        placement: Placement.optional(),
        viewMode: z.enum(['terminal', 'chat']).optional(),
        /** Sent only to hosts advertising `agent-session.account-env.v1`; outside the fingerprint. */
        accountEnv: AgentLaunchAccountEnv.optional(),
        /** Sent only to hosts advertising `agent-session.theme-params.v1`; outside the fingerprint. */
        terminalColorQueryReplies: TerminalColorQueryReplyColorsParam.optional(),
        terminalViewAttributes: z.unknown().optional()
      })
      .strict()
      .superRefine((value, context) => {
        if (value.promptDelivery === 'draft' && !value.prompt?.trim()) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['prompt'],
            message: 'Draft delivery requires a non-empty prompt'
          })
        }
        assertLaunchProfileInSessionOptions(value.sessionOptions, value.launchPreferences, context)
      })
)
