import type { AgentType } from '../../agent-status/contracts/agent-status-types'
import { structuredComposerFailure } from '../failures/structured-agent-session-composer-failure'
import type { StructuredAgentSessionCommandOutcome } from './structured-agent-session-composer'
import { STRUCTURED_AGENT_SESSION_REMOTE_CONTROL_COMMAND } from './structured-agent-session-slash-menu'

/** Claude's `/rc` is its alias for `/remote-control`. */
export function commandName(typed: string, agent: AgentType | undefined): string {
  return agent === 'claude' && typed === 'rc'
    ? STRUCTURED_AGENT_SESSION_REMOTE_CONTROL_COMMAND.name
    : typed
}

/** Claude refuses /remote-control in a chat it does not draw itself, so a Claude chat's is always Orca's. */
export function isClaudeCommand(
  command: { name: string } | null,
  agent: AgentType | undefined
): boolean {
  return (
    agent === 'claude' && command?.name === STRUCTURED_AGENT_SESSION_REMOTE_CONTROL_COMMAND.name
  )
}

export async function dispatch(
  command: { typed: string; argument: string },
  toggleRemoteControl: (() => Promise<boolean>) | undefined
): Promise<StructuredAgentSessionCommandOutcome> {
  if (command.argument) {
    return {
      handled: true,
      accepted: false,
      ...structuredComposerFailure('commandTakesNoArguments', { name: command.typed })
    }
  }
  return toggleRemoteControl
    ? { handled: true, accepted: await toggleRemoteControl(), error: null }
    : {
        handled: true,
        accepted: false,
        ...structuredComposerFailure('commandUnsupportedByHost', { name: command.typed })
      }
}
