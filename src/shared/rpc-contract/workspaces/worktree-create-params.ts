import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { areDevcontainerSetupSteps } from '../../workspace-setup/devcontainer-setup-commands'
import { WorkspaceAttachmentsSchema } from '../../workspace-attachments/workspace-attachment-schema'
import { WorkspaceLinkedItemSchema } from '../../workspace-attachments/workspace-linked-item-schema'
import { TaskSourceContextSchema } from '../../work-items/task-source-context-schema'
import { workspaceSourceSchema } from '../../telemetry/schemas/telemetry-property-schemas'
import { RUNTIME_NAVIGATION_TARGETS } from '../../remote-runtime/session-graph/runtime-navigation'
import { sleepingAgentLaunchConfigSchema } from '../../workspace-session/workspace-session-sleeping-agents'
import { isTuiAgent } from '../../agent-launch/catalog/tui-agent-config'
import { AgentArgs, LaunchPreferences } from '../terminal/agent-session-params'
import { LaunchSourceParam } from '../agent-launch/launch-source-param'
import { CrossStoreParentRefSchema, WorkspaceBotOwnerSchema } from './cross-store-parent-params'
import {
  OptionalBoolean,
  OptionalFiniteNumber,
  OptionalString,
  TriStateLinkedIssue
} from '../rpc-param-primitives'
import {
  AutomationWorkspaceProvenanceRequest,
  CliWorkspaceProvenanceRequest,
  MatchFolderWorkspaces,
  OptionalExecutionHostId,
  OptionalTuiAgent,
  assertLinkedWorkItemSourceContextMatch
} from './worktree-params'

export const WorktreeCreate = lazyZodSchema(() =>
  z
    .object({
      repo: z
        .unknown()
        .transform((v) => (typeof v === 'string' ? v : ''))
        .pipe(z.string().min(1, 'Missing repo selector')),
      /** Scope same-ID repo copies by host; absent retains legacy selector lookup, which refuses ambiguous IDs. */
      repoHostId: OptionalExecutionHostId,
      name: OptionalString,
      /** Generated names may skip/retire candidates; absent means user-typed and bypasses that policy. */
      nameWasGenerated: z.boolean().optional(),
      baseBranch: OptionalString,
      selectedGitMemberIds: z.array(z.string().min(1).max(256)).min(1).max(128).optional(),
      memberBaseBranches: z
        .record(
          z.string().trim().min(1).max(256),
          z
            .string()
            .trim()
            .min(1)
            .max(256)
            .refine((value) => !value.startsWith('-'), 'Invalid git ref')
        )
        .refine((record) => Object.keys(record).length <= 128, 'Too many member base branches')
        .optional(),
      compareBaseRef: OptionalString,
      branchNameOverride: OptionalString,
      branchIntent: z
        .enum(['open-existing', 'open-existing-v2', 'create-new', 'create-exact'])
        .optional(),
      linkedIssue: TriStateLinkedIssue,
      linkedPR: TriStateLinkedIssue,
      linkedLinearIssue: z.string().optional(),
      linkedLinearIssueWorkspaceId: z.union([z.string(), z.null()]).optional(),
      linkedLinearIssueOrganizationUrlKey: z.union([z.string(), z.null()]).optional(),
      linkedGitLabMR: TriStateLinkedIssue,
      linkedGitLabIssue: TriStateLinkedIssue,
      linkedBitbucketPR: TriStateLinkedIssue,
      linkedAzureDevOpsPR: TriStateLinkedIssue,
      linkedGiteaPR: TriStateLinkedIssue,
      linkedWorkItem: WorkspaceLinkedItemSchema.nullable().optional(),
      linkedItems: WorkspaceAttachmentsSchema.optional(),
      linkedTaskSourceContext: TaskSourceContextSchema.nullable().optional(),
      comment: OptionalString,
      displayName: OptionalString,
      displayNameKind: z.enum(['generated', 'user']).optional(),
      telemetrySource: z
        .unknown()
        .transform((value) => {
          const parsed = workspaceSourceSchema.safeParse(value)
          return parsed.success ? parsed.data : undefined
        })
        .optional(),
      workspaceStatus: OptionalString,
      manualOrder: OptionalFiniteNumber,
      // Why: the client's "Nest Workspaces" choice; absent (older clients) keeps the host's own setting.
      nestWorkspaces: z.boolean().optional(),
      // Why: the client's Keep Local Main Up to Date choice; absent (older clients) keeps the host's.
      refreshLocalBaseRefOnWorktreeCreate: z.boolean().optional(),
      localBaseRefSuggestionDismissed: z.boolean().optional(),
      sparseCheckout: z
        .object({
          directories: z.array(z.string()),
          presetId: OptionalString
        })
        .optional(),
      pushTarget: z
        .object({
          remoteName: z.string(),
          branchName: z.string(),
          remoteUrl: OptionalString
        })
        .optional(),
      runHooks: OptionalBoolean,
      activate: OptionalBoolean,
      // Paired desktop/web defaults to caller navigation with no activation event; reveal from the result’s setup/startup/defaultTabs.
      // Explicit targets opt into all-surface reveal.
      navigation: z.enum(RUNTIME_NAVIGATION_TARGETS).optional(),
      parentWorkspace: OptionalString,
      // App-selected parents are manual; absent retains older clients’ CLI provenance.
      parentWorkspaceOrigin: z.literal('manual').optional(),
      envParentWorkspace: OptionalString,
      parentWorktree: OptionalString,
      matchFolderWorkspaces: MatchFolderWorkspaces,
      /** Sent only to hosts advertising worktree.lineage.crossMachine; older hosts strip it. */
      crossStoreParent: CrossStoreParentRefSchema.optional(),
      /** Paired-server bot owner stamp; only trusted from a paired client, stripped by older hosts. */
      botOwner: WorkspaceBotOwnerSchema.optional(),
      // No parent flag: the caller's own workspace implied it.
      crossStoreParentInferredFrom: z
        .enum(['env-workspace', 'terminal-context', 'cwd-context', 'orchestration-context'])
        .optional(),
      cwdParentWorktree: OptionalString,
      // Absent on older clients: retain the existing cwd parent.
      cwdParentAmbiguous: z.literal(true).optional(),
      noParent: OptionalBoolean,
      callerTerminalHandle: OptionalString,
      // Older hosts strip it; a paired route's claim names a session on another host and is dropped.
      callerAgentSessionId: OptionalString,
      orchestrationContext: z
        .object({
          parentWorktreeId: OptionalString,
          orchestrationRunId: OptionalString,
          taskId: OptionalString,
          coordinatorHandle: OptionalString
        })
        .optional(),
      setupOnly: z.boolean().optional(),
      setupDecision: z
        .unknown()
        .transform((v) =>
          typeof v === 'string' && (v === 'run' || v === 'skip' || v === 'inherit') ? v : undefined
        )
        .pipe(z.union([z.enum(['run', 'skip', 'inherit']), z.undefined()]))
        .optional(),
      // A malformed hash never matches, so the host skips setup rather than running unapproved content.
      approvedSetupHash: z.string().max(128).optional(),
      // Lenient: a longer list from a newer client is trimmed instead of failing the create.
      approvedSetupHashes: z
        .array(z.unknown())
        .transform((hashes) =>
          hashes
            .filter((hash): hash is string => typeof hash === 'string' && hash.length <= 128)
            .slice(0, 64)
        )
        .optional(),
      // Client's local Settings hooks for this create; sent only to hosts advertising
      // worktree.create.client-hook-settings.v1, and stripped by older hosts.
      hookSettings: z
        .object({
          scripts: z
            .object({
              setup: z.string().max(100_000).optional(),
              // Joined they must equal `setup`, so it bounds them; N characters hold at most N/2 steps.
              devcontainerCommands: z.array(z.string().max(100_000)).max(50_000).optional(),
              archive: z.string().max(100_000).optional()
            })
            .refine(
              ({ setup, devcontainerCommands }) =>
                devcontainerCommands === undefined ||
                areDevcontainerSetupSteps(devcontainerCommands, setup),
              { message: 'devcontainerCommands must match the setup script' }
            )
            .optional(),
          setupRunPolicy: z.enum(['ask', 'run-by-default', 'skip-by-default']).optional(),
          commandSourcePolicy: z.enum(['shared-only', 'local-only', 'run-both']).optional()
        })
        .optional(),
      // Desktop can prequote startup commands; clients unable to quote for the host send startupAgent.
      startupCommand: OptionalString,
      startupEnv: z.record(z.string(), z.string()).optional(),
      startupLaunchConfig: sleepingAgentLaunchConfigSchema,
      startupCommandDelivery: z.enum(['fast', 'shell-ready']).optional(),
      // Quote agent launches on the execution host because SSH shells can differ from the client’s.
      startupAgent: OptionalTuiAgent,
      startupPrompt: OptionalString,
      startupAgentArgs: AgentArgs.optional(),
      startupSessionOptions: z.record(z.string(), z.string()).optional(),
      startupLaunchPreferences: LaunchPreferences.optional(),
      // Which surface asked for the agent the host launches from `startupAgent` or `startupDraft`.
      launchSource: LaunchSourceParam.optional(),
      // Task-driven mobile creation uses desktop-equivalent host defaults and linked issue/PR draft URLs.
      startupDraft: OptionalString,
      createdWithAgent: z
        .unknown()
        .transform((value) => (isTuiAgent(value) ? value : undefined))
        .optional(),
      // The agent the client starts after the create; only checked before it, so the host still opens the first terminal.
      agentStartedLater: z
        .unknown()
        .transform((value) => (isTuiAgent(value) ? value : undefined))
        .optional(),
      // Reuse the mutation key after connection migration so retries cannot create duplicate worktrees.
      clientMutationId: z.string().min(1).max(128).optional(),
      // Replay-only retries join/replay clientMutationId and refuse if absent so expired keys never duplicate.
      clientMutationReplayOnly: z.boolean().optional(),
      /** The requesting window's pending creation, so the host's in-progress entry shares its id. */
      creationId: z.string().min(1).max(128).optional(),
      automationProvenanceRequest: AutomationWorkspaceProvenanceRequest.optional(),
      // Why unknown: the label is cosmetic, so the host drops a malformed one instead of failing the create.
      clientAutomationProvenance: z.unknown().optional(),
      cliProvenanceRequest: CliWorkspaceProvenanceRequest.optional()
    })
    .superRefine((params, ctx) => {
      assertLinkedWorkItemSourceContextMatch(params, ctx)
      if (
        (params.parentWorkspace || params.parentWorktree || params.crossStoreParent) &&
        params.noParent === true
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Choose either one parent selector or --no-parent.'
        })
      }
      if (
        [params.parentWorkspace, params.parentWorktree, params.crossStoreParent].filter(Boolean)
          .length > 1
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Choose either one parent selector or --no-parent.'
        })
      }
      if (params.startupPrompt !== undefined && params.startupAgent === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'startupPrompt requires startupAgent'
        })
      }
      if (params.clientMutationReplayOnly === true && !params.clientMutationId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'clientMutationReplayOnly requires clientMutationId'
        })
      }
    })
)

export const WorktreePrefetchCreateBase = lazyZodSchema(() =>
  z.object({
    repo: z
      .unknown()
      .transform((v) => (typeof v === 'string' ? v : ''))
      .pipe(z.string().min(1, 'Missing repo selector')),
    baseBranch: OptionalString
  })
)
