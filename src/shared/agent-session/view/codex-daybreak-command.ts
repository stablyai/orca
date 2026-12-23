import type { SlashCommandSuggestion } from '../../native-chat/input/commands/native-chat-slash-commands'
import type { StructuredAgentSessionOptionWriteOptions } from '../options/reconciliation/structured-agent-session-options-write-owner'
import { structuredComposerFailure } from '../failures/structured-agent-session-composer-failure'
import type {
  StructuredAgentSessionCommandOutcome,
  StructuredAgentSessionComposerOptions
} from './structured-agent-session-composer'

export const CODEX_DAYBREAK_COMMAND: SlashCommandSuggestion = {
  name: 'daybreak',
  description: 'Toggle Daybreak Blue for new turns',
  orcaOwned: true
}

export async function toggleCodexDaybreak(
  controller: StructuredAgentSessionComposerOptions,
  argument: string,
  options?: StructuredAgentSessionOptionWriteOptions
): Promise<StructuredAgentSessionCommandOutcome> {
  if (argument) {
    return {
      handled: true,
      accepted: false,
      ...structuredComposerFailure('commandTakesNoArguments', { name: 'daybreak' })
    }
  }
  const program = controller.snapshot.find((row) => row.id === 'cyberAccessProgram')
  if (!program?.settable) {
    return { handled: true, accepted: false, ...structuredComposerFailure('daybreakUnavailable') }
  }
  const next = program.kind.currentValue === 'daybreakBlue' ? 'standard' : 'daybreakBlue'
  const accepted = await controller.setOption(program.id, next, options)
  return accepted
    ? { handled: true, accepted: true, error: null }
    : { handled: true, accepted: false, ...structuredComposerFailure('daybreakApplyFailed') }
}
