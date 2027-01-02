import { normalizeRepoAgentAccountId } from '../../agent-accounts/agent-account-pin'
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  OptionalBoolean,
  OptionalFiniteNumber,
  OptionalPlainString,
  OptionalString,
  TriStateLinkedIssue
} from '../rpc-param-primitives'
import { WorkspaceLinkedItemSchema } from '../../workspace-attachments/workspace-linked-item-schema'
import { WorkspaceAttachmentsSchema } from '../../workspace-attachments/workspace-attachment-schema'
import {
  DiffCommentDeliverySnapshotSchema,
  DiffCommentSchema,
  MobileDiffReviewSchema
} from '../../file-review/diff-comment-schema'
import { TaskSourceContextSchema } from '../../work-items/task-source-context-schema'
import { CrossStoreParentRefSchema, WorkspaceBotOwnerSchema } from './cross-store-parent-params'
import {
  assertLinkedWorkItemSourceContextMatch,
  MatchFolderWorkspaces,
  OptionalExecutionHostId,
  WorktreeSelector
} from './worktree-query-params'

export * from './worktree-query-params'

export const WorktreeSet = lazyZodSchema(() =>
  WorktreeSelector.extend({
    // Empty clears to branch/folder fallback; OptionalString would drop remote clears and restore the old name.
    displayName: OptionalPlainString,
    /** Leaves a name someone chose here alone; older hosts strip it. */
    onlyIfNameAutomatic: z.literal(true).optional(),
    firstAgentMessageRenameError: z.null().optional(),
    // Preserve empty comment updates instead of coercing them to absent.
    comment: OptionalPlainString,
    linkedIssue: TriStateLinkedIssue,
    linkedPR: TriStateLinkedIssue,
    suppressedGitHubPR: z.number().int().positive().nullable().optional(),
    linkedLinearIssue: z.union([z.string(), z.null()]).optional(),
    linkedLinearIssueWorkspaceId: z.union([z.string(), z.null()]).optional(),
    linkedLinearIssueOrganizationUrlKey: z.union([z.string(), z.null()]).optional(),
    linkedGitLabMR: TriStateLinkedIssue,
    linkedGitLabIssue: TriStateLinkedIssue,
    linkedBitbucketPR: TriStateLinkedIssue,
    linkedAzureDevOpsPR: TriStateLinkedIssue,
    linkedGiteaPR: TriStateLinkedIssue,
    linkedWorkItem: WorkspaceLinkedItemSchema.nullable().optional(),
    linkedItems: WorkspaceAttachmentsSchema.optional(),
    linkedItemsBase: WorkspaceAttachmentsSchema.optional(),
    linkedItemsSelectionChanged: z.boolean().optional(),
    linkedTaskSourceContext: TaskSourceContextSchema.nullable().optional(),
    isArchived: OptionalBoolean,
    isUnread: OptionalBoolean,
    // Explicit whole-workspace read intent; older hosts strip this field.
    acknowledgeAttention: z.boolean().optional(),
    isPinned: OptionalBoolean,
    sortOrder: OptionalFiniteNumber,
    manualOrder: OptionalFiniteNumber,
    lastActivityAt: OptionalFiniteNumber,
    createdAt: OptionalFiniteNumber,
    sparseDirectories: z.array(z.string()).optional(),
    sparseBaseRef: OptionalString,
    sparsePresetId: OptionalString,
    baseRef: OptionalString.nullable().optional(),
    workspaceStatus: OptionalString,
    // Why: null returns the workspace to its project's account; older hosts strip both.
    claudeAccountId: z.unknown().transform(normalizeRepoAgentAccountId).optional(),
    codexAccountId: z.unknown().transform(normalizeRepoAgentAccountId).optional(),
    pushTarget: z
      .object({
        remoteName: z.string(),
        branchName: z.string(),
        remoteUrl: OptionalString,
        localBranchName: OptionalString
      })
      .nullable()
      .optional(),
    // Why strict: a dropped note list would still answer ok, so the writer would think its notes saved.
    diffComments: z.array(DiffCommentSchema).optional(),
    // The list the writer started from; the host applies only its changes so other devices' notes survive.
    diffCommentsBase: z.array(DiffCommentSchema).optional(),
    deliveredDiffCommentSnapshots: z.array(DiffCommentDeliverySnapshotSchema).optional(),
    // Older clients may send unsupported review shapes alongside unrelated metadata edits.
    mobileDiffReview: MobileDiffReviewSchema.optional().catch(undefined),
    mobileDiffReviewFileKey: z.string().min(1).optional(),
    parentWorktree: OptionalString,
    matchFolderWorkspaces: MatchFolderWorkspaces,
    /** Sent only to hosts advertising worktree.lineage.crossMachine; older hosts strip it. */
    crossStoreParent: CrossStoreParentRefSchema.optional(),
    /** The cross-store parent is a bot's home, so cleanup on the child's host never groups it; older hosts strip it. */
    crossStoreParentIsBotHome: z.literal(true).optional(),
    /** Paired Hand to bot owner stamp; accepted only from a paired device with how='handed-over'. */
    botOwner: WorkspaceBotOwnerSchema.optional(),
    noParent: OptionalBoolean,
    /** With a parent change: apply it only while the current parent is this workspace key (`folder:<id>`,
     *  `worktree:<id>`); refuses with lineage_parent_changed otherwise, so a newer move stands. */
    ifParentWorkspace: OptionalString,
    /** With a parent change: a bot home also becomes the owner; older hosts strip it. */
    takeBotOwnership: z.literal(true).optional()
  }).superRefine((params, ctx) => {
    assertLinkedWorkItemSourceContextMatch(params, ctx)
    const reviewKey = params.mobileDiffReviewFileKey
    if (
      reviewKey !== undefined &&
      (!params.mobileDiffReview ||
        !Object.hasOwn(params.mobileDiffReview.files, reviewKey) ||
        params.mobileDiffReview.files[reviewKey].key !== reviewKey)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['mobileDiffReviewFileKey'],
        message: 'The review update must include the file it changes.'
      })
    }
    if ((params.parentWorktree || params.crossStoreParent) && params.noParent === true) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Choose either --parent-worktree or --no-parent, not both.'
      })
    }
    if (params.parentWorktree && params.crossStoreParent) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Choose one parent.' })
    }
  })
)

export const WorktreeRemove = lazyZodSchema(() =>
  WorktreeSelector.extend({
    // Omission retains legacy/UI metadata policy; explicit CLI intent overrides it.
    deleteBranch: OptionalBoolean,
    hostId: OptionalExecutionHostId,
    force: OptionalBoolean,
    // Desktop force also means ordinary confirmed delete; PTY-stop waivers need their own field (#11960).
    allowUnverifiedPtyStop: OptionalBoolean,
    runHooks: OptionalBoolean,
    // The shared archive script the user approved. A malformed hash never matches; older hosts strip it.
    approvedArchiveHash: z.string().max(128).optional(),
    // The checkout the person was shown, null when their list had no id. Older hosts strip it and delete.
    shownCheckoutId: z.string().max(1024).nullable().optional(),
    // Waive failed-hook refusal explicitly and record it; independent of force and whether hooks run (#19334).
    allowFailedArchiveHook: OptionalBoolean,
    // A phone's delete, forwarded to its recipe environment: force keeps the other repositories' changes. Older hosts strip it.
    keepCompanionChanges: OptionalBoolean,
    // A phone's forced delete whose sheet showed no changes: refuse, before any hook, if there are some. Older hosts
    // strip it and delete.
    keepUncommittedChanges: OptionalBoolean,
    // The workspace the caller saw listed: refuse, before any hook, unless the target is still it. Older hosts strip it.
    worktreeInstanceId: z.string().min(1).optional(),
    // Reply with Git's outcome instead of on acceptance; older hosts strip it and answer `removing: true` (#35135).
    waitForBackgroundRemoval: OptionalBoolean,
    // Older desktops may automatically force-delete any preserved branch with a saved commit.
    supportsManualBranchRetry: z.literal(true).optional(),
    // The reviewed nested-delete plan; the host re-lists and refuses if it no longer matches.
    approvedNestedWorktrees: z
      .array(
        z.object({
          path: z.string().min(1),
          head: z.string(),
          branch: z.string(),
          checkoutId: z.string().max(1024).optional()
        })
      )
      .min(1)
      .max(1_000)
      .optional(),
    // The caller showed that this also destroys the recipe environment Orca created for the workspace.
    // Absent: today's removal, which leaves that environment running. Older hosts strip it.
    destroyHost: z.literal(true).optional(),
    // Only unregister a freshly verified absent prunable checkout; keep if a directory reappeared. Older hosts strip it.
    requireMissingCheckout: OptionalBoolean,
    // The caller runs inside the target: reply once every refusal passed, then stop it and delete.
    replyBeforeCallerStop: OptionalBoolean
  })
)

// An older host can strip unknown fields, but it cannot remove a non-string selector.
const RuntimeWorktreeSelector = lazyZodSchema(() =>
  z.object({ selector: z.string().startsWith('id:').min(4), runtimeId: z.string().min(1) })
)

export const WorktreeRemoveRequest = lazyZodSchema(() =>
  WorktreeRemove.or(
    WorktreeRemove.extend({
      hostId: OptionalExecutionHostId.unwrap(),
      worktree: RuntimeWorktreeSelector.extend({ receiptId: z.uuid().optional() })
    })
  )
)

/** Archive: delete the checkout, keep the branch and the workspace. Not exposed to users yet. */
export const WorktreeArchive = lazyZodSchema(() =>
  WorktreeSelector.extend({
    hostId: OptionalExecutionHostId
  })
)

/** Restore an archived workspace; `worktree` is its `id:` selector, since Git no longer lists it. */
export const WorktreeRestore = lazyZodSchema(() =>
  WorktreeSelector.extend({
    hostId: OptionalExecutionHostId,
    setupDecision: z.enum(['run', 'skip', 'inherit']).optional()
  })
)

export const WorktreePreviewNestedRemoval = lazyZodSchema(() =>
  WorktreeSelector.extend({
    hostId: OptionalExecutionHostId
  })
)

export const WorktreeForceDeleteBranch = lazyZodSchema(() =>
  WorktreeSelector.extend({
    worktree: WorktreeSelector.shape.worktree.or(
      RuntimeWorktreeSelector.extend({ cleanupId: z.uuid() })
    ),
    hostId: OptionalExecutionHostId,
    branchName: z
      .unknown()
      .transform((v) => (typeof v === 'string' ? v : ''))
      .pipe(z.string().min(1, 'Missing branch name')),
    expectedHead: z
      .unknown()
      .transform((v) => (typeof v === 'string' ? v : ''))
      .pipe(z.string().min(1, 'Missing expected branch head'))
  })
)

export const WorktreeResolvePrBase = lazyZodSchema(() =>
  z.object({
    repo: z
      .unknown()
      .transform((v) => (typeof v === 'string' ? v : ''))
      .pipe(z.string().min(1, 'Missing repo selector')),
    prNumber: z
      .unknown()
      .transform((v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0))
      .pipe(z.number().int().positive('Missing PR number')),
    headRefName: OptionalString,
    baseRefName: OptionalString,
    isCrossRepository: OptionalBoolean,
    /** The user creating or launching from the PR; older hosts drop it. */
    wakeWslDistro: OptionalBoolean
  })
)

export const WorktreeResolveMrBase = lazyZodSchema(() =>
  z.object({
    repo: z
      .unknown()
      .transform((v) => (typeof v === 'string' ? v : ''))
      .pipe(z.string().min(1, 'Missing repo selector')),
    mrIid: z
      .unknown()
      .transform((v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0))
      .pipe(z.number().int().positive('Missing MR number')),
    sourceBranch: OptionalString,
    targetBranch: OptionalString,
    isCrossRepository: OptionalBoolean,
    /** The user creating from the MR; older hosts drop it. */
    wakeWslDistro: OptionalBoolean
  })
)
