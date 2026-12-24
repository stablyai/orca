import type { AgentStatusStore } from '../../../shared/agent-status/store/agent-status-store'
import {
  commitTmuxSelectedStatus,
  commitTmuxUnavailable
} from '../../../shared/agent-hook-listener/presence/tmux-selected-status'
import { TmuxAgentHookOwner } from '../../../shared/agent-hook-listener/presence/tmux-agent-hook-owner'
import type { TmuxManagedPty } from '../../../shared/agent-hook-listener/presence/tmux-agent-hook-contract'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import type { AgentHookUnavailableEnvelope } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'

export function createRelayTmuxHookOwner(options: {
  getRoot?: (paneKey: string) => Promise<TmuxManagedPty | null>
  isRetired: (paneKey: string) => boolean
  store: () => AgentStatusStore
  publish: (event: AgentHookEventPayload) => void
  takeLegacyIdentity: (paneKey: string) => AgentHookEventPayload | undefined
  forwardUnavailable?: (envelope: AgentHookUnavailableEnvelope) => void
}): TmuxAgentHookOwner | undefined {
  if (!options.getRoot) {
    return undefined
  }
  return new TmuxAgentHookOwner({
    store: options.store,
    getRoot: options.getRoot,
    isRetired: options.isRetired,
    publish: (event, observedAt, subject, stateStartedAt, visibleStateStartedAt) => {
      const status = commitTmuxSelectedStatus(
        options.store(),
        subject,
        event,
        observedAt,
        stateStartedAt,
        undefined,
        visibleStateStartedAt
      )
      if (!status) {
        return
      }
      options.publish({ ...event, hostEvidenceObservedAt: status.evidenceObservedAt })
    },
    unavailable: (paneKey, subject, identity) => {
      if (!subject) {
        return
      }
      const prior = options.takeLegacyIdentity(paneKey)
      const envelope = commitTmuxUnavailable(options.store(), subject, prior ?? identity)
      if (envelope) {
        options.forwardUnavailable?.(envelope)
      }
    }
  })
}
