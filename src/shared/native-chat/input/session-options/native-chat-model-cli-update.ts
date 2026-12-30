import {
  agentCliManualUpdate,
  type AgentCliChannelLag,
  type AgentCliModelRequirement,
  type AgentCliUpdate
} from '../../../agent-launch/installation/agent-cli-update'
import type { AgentCliUpdateRun } from '../../../agent-launch/installation/agent-cli-update-runs'
import { compareAppVersions } from '../../../app-lifecycle/identity/app-version'
import type { SessionOptionsCliUpdate } from '../native-chat-session-options'
import { nativeChatModelSearchMatcher, nativeChatModelSearchText } from './native-chat-model-search'

export type ModelCliUpdateFacts = Omit<SessionOptionsCliUpdate, 'start' | 'openFailure'>

/** What a model list says about the user's own CLI, or undefined while no listed model needs a newer one. */
export function modelCliUpdateFacts(host: {
  update: AgentCliUpdate | null
  channelLag?: AgentCliChannelLag | null
  run: AgentCliUpdateRun | null
}): ModelCliUpdateFacts | undefined {
  const { update, run } = host
  const channelLag = host.channelLag?.models.length ? host.channelLag : null
  const models = update?.models ?? []
  const agent = (models.length ? update?.agent : undefined) ?? channelLag?.agent
  return agent
    ? {
        agent,
        models,
        runnable: update?.runnable === true,
        manual: update ? agentCliManualUpdate(update) : null,
        ...(channelLag ? { channelLag } : {}),
        phase: run?.phase === 'queued' ? 'running' : (run?.phase ?? 'idle')
      }
    : undefined
}

export type ResolvedModelCliUpdatePrompt = {
  kind: 'update' | 'channel-lag'
  models: readonly AgentCliModelRequirement[]
  requiredVersion: string
  channelLatestVersion?: string
  switchCommand?: string
}

/** Resolves unlisted required model(s) matching `query` for the in-list section, or null when none match. */
export function resolveModelCliUpdatePrompt(
  cliUpdate: ModelCliUpdateFacts | undefined,
  listedIds: ReadonlySet<string>,
  query: string
): ResolvedModelCliUpdatePrompt | null {
  if (!cliUpdate) {
    return null
  }
  const match = nativeChatModelSearchMatcher(query)
  const pick = (list: readonly AgentCliModelRequirement[]) =>
    list.filter(
      (m) => !listedIds.has(m.id) && (!match || match(nativeChatModelSearchText([m.id, m.name])))
    )
  const max = (list: readonly AgentCliModelRequirement[]) =>
    list.reduce(
      (a, b) => (compareAppVersions(b.minVersion, a) > 0 ? b.minVersion : a),
      list[0].minVersion
    )
  const reachable = pick(cliUpdate.models)
  if (reachable.length > 0) {
    return { kind: 'update', models: reachable, requiredVersion: max(reachable) }
  }
  const lag = cliUpdate.channelLag
  const lagged = lag ? pick(lag.models) : []
  return lag && lagged.length > 0
    ? {
        kind: 'channel-lag',
        models: lagged,
        requiredVersion: max(lagged),
        channelLatestVersion: lag.channelLatestVersion,
        ...(lag.switchCommand ? { switchCommand: lag.switchCommand } : {})
      }
    : null
}

/** The one thing the user can do about it, or null when nothing helps yet. */
export function modelCliUpdateAction(
  match: ResolvedModelCliUpdatePrompt,
  cliUpdate: ModelCliUpdateFacts
): { kind: 'copy'; command: string } | { kind: 'open'; url: string } | { kind: 'run' } | null {
  if (match.kind === 'channel-lag') {
    return match.switchCommand ? { kind: 'copy', command: match.switchCommand } : null
  }
  if (cliUpdate.runnable) {
    return { kind: 'run' }
  }
  const { manual } = cliUpdate
  if (manual && 'command' in manual) {
    return { kind: 'copy', command: manual.command }
  }
  return manual && 'url' in manual ? { kind: 'open', url: manual.url } : null
}

/** The package a switch command installs, e.g. `claude-code@latest`. */
export function modelCliSwitchTarget(switchCommand: string): string {
  return switchCommand.trim().split(/\s+/).at(-1) ?? ''
}
