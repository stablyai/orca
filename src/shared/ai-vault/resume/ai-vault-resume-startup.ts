// Share desktop/mobile saved-conversation startups using host platform, actual shell and launch settings.

import { isAntigravityReferenceSession } from '../../agent-session/lifecycle/provider-handles/antigravity-session-origin'
import type { AiVaultSession } from '../contracts/ai-vault-types'
import { aiVaultSessionInNewFolder } from './ai-vault-moved-folder'
import {
  buildAiVaultResumeCommand,
  buildAiVaultResumeShellCommand,
  realHomeCodexResumeEnvDeletion
} from './ai-vault-resume-command'
import {
  isResumableTuiAgent,
  type AgentProviderSessionMetadata,
  type SleepingAgentLaunchConfig
} from '../../agent-session/lifecycle/agent-session-resume'
import { kiroHomeFromSessionFilePath, normalizeAiVaultResumeFilePath } from './ai-vault-resume-path'
import { dshHomeFromSessionFilePath } from '../../dsh-session-log'
import {
  resolveTuiAgentLaunchRawArgs,
  resolveTuiAgentLaunchEnv,
  type AgentLaunchProfileSettings
} from '../../agent-launch/choices/tui-agent-launch-defaults'
import { resolveAgentLaunchCommand } from '../../agent-launch/startup/tui-agent-launch-command'
import { resolveAgentStartupPlanInputs } from '../../agent-launch/startup/agent-startup-plan-inputs'
import { buildAgentStartupPlan } from '../../agent-launch/startup/tui-agent-startup'
import { buildAgentResumeStartupPlan } from '../../agent-launch/startup/tui-agent-resume-startup'
import {
  resolveStartupShell,
  tokenizeStartupCommand,
  type AgentStartupShell
} from '../../agent-launch/startup/tui-agent-startup-shell'
import {
  getTuiAgentLaunchCommand,
  isTuiAgent,
  TUI_AGENT_CONFIG
} from '../../agent-launch/catalog/tui-agent-config'
import { assertOpenCodeCopyUsesLocalStore } from '../../agent-launch/startup/opencode-launch-command'
import { CLI_CONVERSATION_ADOPTING_AGENTS } from '../../agent-session/view/structured-agent-cli-conversation-adoption'
import type { GlobalSettings } from '../../settings/global-settings-types'
import { managedDataAccountResumeEnv } from '../../agent-launch/environment/managed-data-account-resume'
import { buildAntigravityReferenceStartup } from './ai-vault-antigravity-reference-startup'

export type AiVaultResumeCommandSession = Pick<
  AiVaultSession,
  'agent' | 'sessionId' | 'cwd' | 'codexHome'
> & { fresh?: true } & Partial<
    Pick<
      AiVaultSession,
      | 'executionHostId'
      | 'executionHostPlatform'
      | 'resumeCommand'
      | 'filePath'
      | 'installedAgentCommand'
      | 'movedTo'
    >
  >

export type AiVaultResumeStartup = {
  agent?: AiVaultSession['agent']
  command: string
  cwd?: string
  env?: Record<string, string>
  envToDelete?: string[]
  launchConfig?: SleepingAgentLaunchConfig
  providerSession?: AgentProviderSessionMetadata
  /** What `command` asks a new conversation; a paired host starts it from this instead. */
  prompt?: string
}

export type AiVaultResumeLaunchSettings = Partial<Pick<GlobalSettings, 'agentCmdOverrides'>> &
  AgentLaunchProfileSettings

/** The platform and live shell a resume line is written for, and the Codex home it pins. */
export type AiVaultResumeHostShell = {
  platform: NodeJS.Platform
  /** OS that runs the agent when `platform` is only a quoting guess; null when unreported, absent when `platform`. */
  agentHostPlatform?: NodeJS.Platform | null
  codexHome: string | null
  liveShell: AgentStartupShell | undefined
}

type AiVaultResumeStartupArgs = {
  session: AiVaultResumeCommandSession
  host: AiVaultResumeHostShell
  settings: AiVaultResumeLaunchSettings | null | undefined
  commandOverride?: string | null
}

export function getAiVaultAgentProviderSession(
  session: Pick<AiVaultSession, 'agent' | 'sessionId'> & { filePath?: string }
): AgentProviderSessionMetadata | null {
  // History already resolves Vibe's account from its scanned file on the execution host.
  if (!isResumableTuiAgent(session.agent) || session.agent === 'mistral-vibe') {
    return null
  }
  if (isAntigravityReferenceSession(session)) {
    return null
  }
  if (session.agent === 'antigravity' || session.agent === 'cursor') {
    return { key: 'conversation_id', id: session.sessionId }
  }
  if (session.agent === 'pi' || session.agent === 'prime-agent') {
    return session.filePath
      ? { key: 'session_id', id: session.sessionId, transcriptPath: session.filePath }
      : null
  }
  // A Hermes row's `<store>#<id>` names the profile every resume, restore and host rebuild must pin.
  if (session.agent === 'hermes' && session.filePath?.includes('#')) {
    return { key: 'session_id', id: session.sessionId, transcriptPath: session.filePath }
  }
  return { key: 'session_id', id: session.sessionId }
}

function resumeCommandOverrides(
  args: AiVaultResumeStartupArgs
): NonNullable<GlobalSettings['agentCmdOverrides']> {
  const { agent, installedAgentCommand } = args.session
  const overrides = args.settings?.agentCmdOverrides
  if (!isTuiAgent(agent)) {
    return { ...overrides }
  }
  const command =
    args.commandOverride?.trim() || overrides?.[agent]?.trim() || installedAgentCommand
  return { ...overrides, ...(command ? { [agent]: command } : {}) }
}

/** A resume run on the host itself: no prebuilt remote command. */
export function buildAiVaultLocalResumeStartup(
  args: AiVaultResumeStartupArgs & {
    agentArgs?: string
    embedCwd: boolean
    /** Copy-path only: names the pasted line must strip off the agent itself.
     *  Spawned startups drop them through `envToDelete` instead. */
    clearEnvNames?: readonly string[]
  }
): AiVaultResumeStartup {
  const { settings, embedCwd, clearEnvNames } = args
  const { platform, codexHome, liveShell } = args.host
  // A Windows shell has no `/mnt/d/…`: a chat that named its folder as Windows does keeps doing so.
  const namesWindowsPath = platform === 'win32' && args.session.cwd?.startsWith('\\\\')
  const session = aiVaultSessionInNewFolder(
    args.session,
    embedCwd && !namesWindowsPath ? 'command-line' : 'terminal'
  )
  const resumeFilePath = normalizeAiVaultResumeFilePath(session.filePath, platform)
  const kiroHome = session.agent === 'kiro' ? kiroHomeFromSessionFilePath(resumeFilePath) : null
  const dshHome = session.agent === 'dsh' ? dshHomeFromSessionFilePath(resumeFilePath) : null
  // Why: Pi resumes by transcript path, spelled for the shell it runs in (#24408).
  const localProviderSession = getAiVaultAgentProviderSession({
    ...session,
    filePath: resumeFilePath
  })
  const accountEnv = managedDataAccountResumeEnv(session)
  const cwd = embedCwd ? session.cwd : null
  const startupCwd = !embedCwd && session.cwd ? { cwd: session.cwd } : {}
  if (isAntigravityReferenceSession(session)) {
    const reference = buildAntigravityReferenceStartup({
      session: { sessionId: session.sessionId, filePath: resumeFilePath },
      cwd,
      platform,
      shell: liveShell,
      commandOverride: args.commandOverride,
      settings
    })
    if (reference) {
      return { ...reference, ...startupCwd }
    }
  }
  if (localProviderSession && isResumableTuiAgent(session.agent)) {
    const startupPlan = buildAgentResumeStartupPlan({
      agent: session.agent,
      providerSession: localProviderSession,
      cmdOverrides: resumeCommandOverrides(args),
      platform,
      agentHostPlatform: args.host.agentHostPlatform,
      shell: liveShell,
      agentArgs:
        args.agentArgs ??
        resolveTuiAgentLaunchRawArgs(
          session.agent,
          settings,
          undefined,
          resolveStartupShell(platform, liveShell)
        ),
      agentEnv: {
        ...resolveTuiAgentLaunchEnv(session.agent, settings, platform),
        ...accountEnv,
        ...(kiroHome ? { KIRO_HOME: kiroHome } : {}),
        ...(dshHome ? { DSH_HOME: dshHome } : {})
      },
      resumeInLaunchCwd: true,
      keepForkArg: true,
      ...(session.agent === 'omp' && resumeFilePath ? { ompResumeFilePath: resumeFilePath } : {})
    })
    if (startupPlan) {
      return {
        command:
          session.agent === 'omp'
            ? buildAiVaultResumeCommand({
                agent: session.agent,
                sessionId: session.sessionId,
                resumeFilePath,
                cwd,
                platform,
                commandOverride: startupPlan.launchConfig.agentCommand,
                codexHome,
                shell: liveShell,
                clearEnvNames
              })
            : buildAiVaultResumeShellCommand({
                resumeCommand: startupPlan.launchCommand,
                cwd,
                platform,
                codexHome,
                kiroHome,
                dshHome,
                shell: liveShell,
                clearEnvNames
              }),
        ...(startupPlan.env ? { env: startupPlan.env } : {}),
        ...realHomeCodexResumeEnvDeletion(session),
        ...startupCwd,
        launchConfig: startupPlan.launchConfig,
        providerSession: localProviderSession
      }
    }
  }

  let commandOverride = args.commandOverride
  let env = accountEnv
  if (session.agent === 'mistral-vibe') {
    const shell = resolveStartupShell(platform, liveShell)
    const resolved = resolveAgentLaunchCommand({
      agent: 'mistral-vibe',
      platform,
      shell,
      cmdOverrides: resumeCommandOverrides(args),
      agentArgs:
        args.agentArgs ??
        (settings
          ? resolveTuiAgentLaunchRawArgs(session.agent, settings, undefined, shell)
          : undefined)
    })
    if (!resolved.ok) {
      throw new Error(resolved.error)
    }
    commandOverride = resolved.command
    env = { ...resolveTuiAgentLaunchEnv(session.agent, settings, platform), ...accountEnv }
  }
  return {
    command: buildAiVaultResumeCommand({
      agent: session.agent,
      sessionId: session.sessionId,
      // Forward OMP transcript paths during local rebuilds so custom/WSL stores cannot fall back to default-store ID lookup.
      resumeFilePath,
      cwd,
      platform,
      commandOverride,
      codexHome,
      // Fallbacks also handle non-resumable agents; quote for the live Windows shell like startup plans.
      shell: liveShell,
      clearEnvNames
    }),
    ...(Object.keys(env).length ? { env } : {}),
    ...startupCwd,
    ...realHomeCodexResumeEnvDeletion(session)
  }
}

/** Return null without fork support: plain resume would create a second writer on the chat's conversation. Omit providerSession because the copy owns a new ID and cold restore must not resume the source. */
export function buildAiVaultForkStartup(
  args: AiVaultResumeStartupArgs
): AiVaultResumeStartup | null {
  const { settings } = args
  const session = aiVaultSessionInNewFolder(args.session)
  const { platform, codexHome, liveShell } = args.host
  if (session.fresh && isTuiAgent(session.agent)) {
    const startup = buildAgentStartupPlan({
      ...resolveAgentStartupPlanInputs({
        agent: session.agent,
        platform,
        shell: liveShell,
        isRemote: false,
        settings: { ...settings, agentCmdOverrides: resumeCommandOverrides(args) }
      }),
      prompt: '',
      allowEmptyPromptLaunch: true
    })
    return (
      startup && {
        command: startup.launchCommand,
        launchConfig: startup.launchConfig,
        ...(startup.env ? { env: startup.env } : {}),
        ...(session.cwd ? { cwd: session.cwd } : {})
      }
    )
  }
  const providerSession = getAiVaultAgentProviderSession({
    ...session,
    filePath: normalizeAiVaultResumeFilePath(session.filePath, platform)
  })
  if (!providerSession || !isResumableTuiAgent(session.agent)) {
    return null
  }
  const plan = buildAgentResumeStartupPlan({
    agent: session.agent,
    providerSession,
    cmdOverrides: resumeCommandOverrides(args),
    platform,
    agentHostPlatform: args.host.agentHostPlatform,
    shell: liveShell,
    agentArgs: resolveTuiAgentLaunchRawArgs(
      session.agent,
      settings,
      undefined,
      resolveStartupShell(platform, liveShell)
    ),
    agentEnv: resolveTuiAgentLaunchEnv(session.agent, settings, platform),
    resumeInLaunchCwd: true,
    fork: true
  })
  if (!plan) {
    return null
  }
  return {
    command: buildAiVaultResumeShellCommand({
      resumeCommand: plan.launchCommand,
      cwd: null,
      platform,
      codexHome,
      shell: liveShell
    }),
    ...(plan.env ? { env: plan.env } : {}),
    ...realHomeCodexResumeEnvDeletion(session),
    ...(session.cwd ? { cwd: session.cwd } : {}),
    launchConfig: plan.launchConfig
  }
}

/** Check every possible chat-owning CLI before copying: OpenCode copies live in the local store and launch args must not redirect them. */
export function assertAiVaultCopiedSessionStoreAllowed(args: AiVaultResumeStartupArgs): void {
  const row = args.session.agent
  if (row !== 'opencode' && row !== 'opencode2') {
    return
  }
  const { platform, liveShell } = args.host
  const adopting =
    row === 'opencode'
      ? CLI_CONVERSATION_ADOPTING_AGENTS.opencode
      : CLI_CONVERSATION_ADOPTING_AGENTS.opencode2
  for (const agent of adopting) {
    const command =
      (agent === row ? args.commandOverride?.trim() : undefined) ||
      args.settings?.agentCmdOverrides?.[agent] ||
      getTuiAgentLaunchCommand(TUI_AGENT_CONFIG[agent], platform)
    const parsed = tokenizeStartupCommand(
      `${command} ${resolveTuiAgentLaunchRawArgs(agent, args.settings, undefined, resolveStartupShell(platform, liveShell))}`,
      resolveStartupShell(platform, liveShell)
    )
    if (!parsed.ok) {
      throw new Error('This session cannot be opened in the CLI.')
    }
    assertOpenCodeCopyUsesLocalStore(parsed.tokens.slice(1))
  }
}
