import { providerDetailShown } from './automation-run-content'

// One English table for automation run skip/failure reasons: main persists `error`, the renderer translates by code.
// Skip coalescing keys on exact `error` text, so wording changes here also split folded runs.
export const AUTOMATION_RUN_FAILURE_COPY = {
  noDispatchHost: 'No Orca window was available to launch the automation.',
  unevaluableSchedule: 'Orca could not evaluate this automation and skipped the occurrence.',
  noRunnableHost: 'This automation has no host to run on.',
  wslMoveInProgress:
    "This automation's project is moving to its WSL host, so Orca skipped this run. Runs resume when the move finishes.",
  wslMoveOwnedByHost:
    "This automation's project now runs on its WSL host, which runs this automation there. Orca no longer runs this local copy.",
  managedHostServer: 'Needs migration to {{host}}',
  missedGraceWindow: 'This run was past its missed-run grace window when Orca next checked.',
  targetMissing:
    'The automation host is no longer registered, so this automation has nowhere to run.',
  targetReplaced:
    'The automation host was removed and re-registered, so this automation must be re-adopted before it can run.',
  workspaceHostAmbiguous:
    'The automation workspace spans more than one host, so Orca cannot tell which one to run it on.',
  legacyTwinHosts:
    'This automation was saved before Orca tracked which host it runs on, and its project is on more than one host. Open the automation and pick the host it should run on.',
  targetUnavailable: 'Automation run target is no longer available.',
  remoteSchedulingUnavailable:
    'Remote-server automation scheduling is not available from this Orca client yet. Run this automation on the remote server or update Orca when durable remote scheduling is available.',
  projectSetupMissing: 'Project is not set up on the selected automation host anymore.',
  projectSetupNotReady: 'Project setup on the selected automation host is {{setupState}}.',
  targetSetupMismatch: 'Automation run target no longer matches the selected project host setup.',
  repoUnavailable: 'Repository for the selected automation host is no longer available.',
  repoDetached: 'Repository is no longer attached to the selected automation host.',
  projectPathChanged: 'Project path for the selected automation host has changed.',
  automationChanged: 'The automation changed before this run could launch.',
  destinationChanged: 'The automation destination changed before this run could launch.',
  hooksReviewBlocked:
    'The agent is waiting for someone to review new or changed hooks ("Hooks need review"). Open this run and trust them, or remove them. Scheduled runs keep going and succeed once nothing needs review.',
  agentNeverStarted: 'Automation agent never started after the prompt was submitted.',
  agentNoCompletion: 'Automation agent did not report completion.',
  agentInterrupted: 'The agent was interrupted before it finished this run.',
  agentStoppedOnError: '{{agent}} stopped on an error before it finished this run.',
  watchTimedOut: 'Orca stopped watching this run after 6h without a completion signal.',
  agentDidNotReceiveQueuedPrompt:
    '{{agent}} did not receive this queued prompt. Open the chat before running again.',
  agentCouldNotConfirmPromptOpenChatRunningItAgain:
    "{{agent}} could not confirm this run's prompt. Open the chat before running it again.",
  agentCouldNotConfirmPromptOpenChat:
    "{{agent}} could not confirm this run's prompt. Open the chat before running again.",
  agentCouldNotConfirmPromptOpenRun:
    "{{agent}} could not confirm this run's prompt. Open the run before trying again.",
  agentInterruptedOpenChat: '{{agent}} was Interrupted. Open the chat or run the automation again.',
  agentDidNotComplete: '{{agent}} did not complete this run. Open the chat and try again.',
  agentDidNotStartSlept:
    "{{agent}} did not start (the machine may have slept or startup timed out), so it never received this run's prompt. Run the automation again.",
  agentResultNotRecorded:
    "Orca restarted before this run's result was recorded. Open {{agent}}'s chat to see how it ended.",
  agentCommandMissing:
    'Automation agent did not start; this host could not run its command ({{missingCommandLine}}).',
  agentNoResultWithin6h:
    '{{agent}} did not report a result within 6 hours. Open the chat before running again.',
  agentUnconfirmedAfterRestart:
    '{{agent}} could not confirm this run after Orca restarted. Open its workspace before running again.',
  agentStoppedReporting:
    "{{agent}} stopped reporting this run's result. Open the chat before running again.",
  runCancelled: 'Cancelled before Orca saw it finish.',
  wslDistroStopped:
    'The WSL distro {{distro}} is stopped, so this scheduled run did not start it. Start the distro or use Run now; later runs go ahead while it runs.',
  wslBridgeOffline:
    'Projects in {{distro}} opened from Windows are offline. Move them to the {{distro}} host, or remove them from Orca. If {{distro}} uses WSL 1, convert it first: {{command}}',
  wslBridgeOfflineDrive:
    'Windows-drive projects opened through {{distro}} are offline. Open them at their Windows drive path, or remove them from Orca.',
  wslBridgeOfflineDriveWorkspace:
    'This workspace is inside {{distro}}, which Orca no longer opens from Windows. Remove it from Orca (its files stay in {{distro}}), or open it from a WSL terminal.',
  botsOff: 'Bots are turned off in Settings, so Orca skipped this run.',
  botsOffByTeam: 'Bots are turned off by your team, so Orca skipped this run.',
  botMissing: 'The bot this automation runs as no longer exists.',
  botFolderMissing: "The bot's folder is no longer available.",
  botPaused: '{{bot}} is paused, so Orca skipped this run.',
  earlierRunQueued:
    'An earlier scheduled run was still waiting to start, so Orca skipped this one.',
  mailSenderNotConfirmed:
    "A new email matched this rule, but Orca could not confirm its sender from Gmail's checks, so it was skipped.",
  chatMoveInProgress: 'This chat is being moved. No message was sent.',
  sessionBusy: 'Session busy',
  gitIndexLocked:
    "Git's index.lock file is blocking this workspace, so Orca skipped this run. Wait for Git to finish. If no Git command is running here, delete the file and try again. To find it, run this in the workspace: git rev-parse --git-path index.lock",
  precheckDidNotExit: 'Precheck did not exit within {{seconds}} s.',
  newWorkspaceDidNotStart: 'The new workspace and its agent did not start within {{seconds}} s.',
  chatDidNotTakeRun: "The agent's chat did not take this run within {{seconds}} s.",
  terminalDidNotStart: "The agent's terminal did not start within {{seconds}} s."
} as const

export type AutomationRunFailureCode = keyof typeof AUTOMATION_RUN_FAILURE_COPY

/** Fixed reason codes recorded on failed runs without adding localized copy overrides. */
export const AUTOMATION_RUN_EXTRA_FAILURE_CODES = [
  'botMessageRemoved',
  'botMessageStopped',
  'botMessageEdited',
  'botResultUnattributed',
  'botResultUnread',
  'botTurnFailed',
  'botTurnCancelled',
  'botTurnSuperseded',
  'agentAuthFailed',
  'agentSignedOut',
  'agentUsageLimit',
  'agentContextOrModel',
  'agentInstallOrConfig',
  'hostDiskFull',
  'hostFault',
  'providerUnavailable',
  'providerError',
  'providerRejected',
  'providerSafetyStopped',
  'sendRefused',
  'sendWithdrawn',
  'sendTransportFailed',
  'sendStartFailed',
  'sendRejectedContent',
  'sendUndelivered',
  'botChatUnavailable',
  'botAccessLost',
  'providerRelayUnreachable',
  'transientStartFailure',
  'botBackgroundTimedOut',
  'botMissingThread',
  'botEmptyReply',
  'botThreadPostFailed',
  'botNoteDeliveryFailed',
  'botChatDeliveryFailed',
  'botOwnerPostFailed',
  'botInvalidDestination',
  'botLocalPostFailed',
  'botCloudSignedOut',
  'botCloudDisconnected',
  'botCloudPostFailed',
  'agentBlockedTrust',
  'agentBlockedUpdate',
  'agentBlockedFolder',
  'agentBlockedModel',
  'agentBlockedHooks',
  'agentBlockedInteractive',
  'agentBlockedApproval',
  'agentBlockedSignIn',
  'agentBlockedStartupMenu',
  'agentBlockedComposerText',
  'terminalExitedNonzero',
  'terminalSignaled',
  'terminalClosedByUser',
  'observationStopped',
  'strandedPending',
  'strandedDispatching',
  'strandedTerminalLost',
  'agentExitedWithoutCompletion',
  'terminalStartupFailed',
  'terminalDeliveryFailed',
  'terminalPromptNotDelivered',
  'chatStartExpired',
  'chatPromptUnconfirmed'
] as const

export type AutomationRunExtraFailureCode = (typeof AUTOMATION_RUN_EXTRA_FAILURE_CODES)[number]

/** Every non-cancel failure code recognized by the daily automation-run count and its schema. */
export type AutomationRunDailyFailureCode = Exclude<
  AutomationRunFailureCode | AutomationRunExtraFailureCode,
  'runCancelled'
>

export const AUTOMATION_RUN_DAILY_FAILURE_CODES: ReadonlySet<string> = new Set([
  ...Object.keys(AUTOMATION_RUN_FAILURE_COPY).filter((key) => key !== 'runCancelled'),
  ...AUTOMATION_RUN_EXTRA_FAILURE_CODES
])

export function isAutomationRunDailyFailureCode(
  code: unknown
): code is AutomationRunDailyFailureCode {
  return typeof code === 'string' && AUTOMATION_RUN_DAILY_FAILURE_CODES.has(code)
}

/** Pairs an existing stored error string with a closed-list reason code without changing copy. */
export function automationRunCodedError(
  errorCode: AutomationRunExtraFailureCode,
  error: string
): { error: string; errorCode: AutomationRunExtraFailureCode } {
  return { error, errorCode }
}

/** A launch step outlived its limit; `seconds` is that limit. */
export type AutomationLaunchStepTimeoutCode =
  | 'precheckDidNotExit'
  | 'newWorkspaceDidNotStart'
  | 'chatDidNotTakeRun'
  | 'terminalDidNotStart'

/** Run outcomes that name the agent, e.g. "Claude". */
export type AutomationAgentNamedFailureCode =
  | 'agentDidNotReceiveQueuedPrompt'
  | 'agentCouldNotConfirmPromptOpenChatRunningItAgain'
  | 'agentCouldNotConfirmPromptOpenChat'
  | 'agentCouldNotConfirmPromptOpenRun'
  | 'agentInterruptedOpenChat'
  | 'agentDidNotComplete'
  | 'agentDidNotStartSlept'
  | 'agentResultNotRecorded'
  | 'agentNoResultWithin6h'
  | 'agentUnconfirmedAfterRestart'
  | 'agentStoppedOnError'
  | 'agentStoppedReporting'

/** Optional wire/persisted fields next to the English `error`; absent on older hosts and records. */
export type AutomationRunFailureCodeFields = {
  errorCode?: string
  errorParams?: Record<string, string | number>
  providerDetail?: string
}

export type AutomationRunFailure = { error: string } & AutomationRunFailureCodeFields

export function automationRunFailure(
  errorCode: Exclude<
    AutomationRunFailureCode,
    | 'projectSetupNotReady'
    | 'wslDistroStopped'
    | 'wslBridgeOffline'
    | 'wslBridgeOfflineDrive'
    | 'wslBridgeOfflineDriveWorkspace'
    | 'managedHostServer'
    | 'botPaused'
    | AutomationLaunchStepTimeoutCode
    | AutomationAgentNamedFailureCode
    | 'agentCommandMissing'
  >
): AutomationRunFailure
export function automationRunFailure(
  errorCode: 'projectSetupNotReady',
  params: { setupState: string }
): AutomationRunFailure
export function automationRunFailure(
  errorCode: 'wslDistroStopped' | 'wslBridgeOfflineDrive' | 'wslBridgeOfflineDriveWorkspace',
  params: { distro: string }
): AutomationRunFailure
export function automationRunFailure(
  errorCode: 'wslBridgeOffline',
  params: { distro: string; command: string }
): AutomationRunFailure
export function automationRunFailure(
  errorCode: 'managedHostServer',
  params: { host: string }
): AutomationRunFailure
export function automationRunFailure(
  errorCode: 'botPaused',
  params: { bot: string }
): AutomationRunFailure
export function automationRunFailure(
  errorCode: AutomationLaunchStepTimeoutCode,
  params: { seconds: string }
): AutomationRunFailure
export function automationRunFailure(
  errorCode: AutomationAgentNamedFailureCode,
  params: { agent: string }
): AutomationRunFailure
export function automationRunFailure(
  errorCode: 'agentCommandMissing',
  params: { missingCommandLine: string }
): AutomationRunFailure
export function automationRunFailure(
  errorCode: AutomationRunFailureCode,
  params?: Record<string, string>
): AutomationRunFailure {
  const template: string = AUTOMATION_RUN_FAILURE_COPY[errorCode]
  return params
    ? {
        error: template.replace(/\{\{(\w+)\}\}/g, (match, key: string) => params[key] ?? match),
        errorCode,
        errorParams: params
      }
    : { error: template, errorCode }
}

// Main records a blocked agent as "Automation agent is blocked: <reason>." with no code.
const BLOCKED_AGENT_ERROR = /^Automation agent is blocked: (?:agent-|codex-)?([a-z0-9-]+)\.?$/

/** The prompt a blocked agent stopped at, such as `trust-workspace`; null for any other error. */
export function automationRunBlockedPrompt(error: string): string | null {
  return BLOCKED_AGENT_ERROR.exec(error)?.[1] ?? null
}

/** A run's provider detail, left out when a text already shown beside it contains it. */
export function automationRunProviderDetail(
  detail: string | undefined,
  shown: readonly (string | null | undefined)[]
): Pick<AutomationRunFailureCodeFields, 'providerDetail'> {
  return detail && !providerDetailShown(detail, shown) ? { providerDetail: detail } : {}
}
