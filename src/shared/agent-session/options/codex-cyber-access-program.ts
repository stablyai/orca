import type { SessionOptionDescriptor } from '../../native-chat/input/native-chat-session-options'
import type { StructuredAgentSessionOptionState } from './structured-agent-session-options'

export const CODEX_CYBER_ACCESS_PROGRAMS = ['standard', 'daybreakBlue'] as const
export type CodexCyberAccessProgram = (typeof CODEX_CYBER_ACCESS_PROGRAMS)[number]

export function isCodexCyberAccessProgram(value: unknown): value is CodexCyberAccessProgram {
  return value === 'standard' || value === 'daybreakBlue'
}

/** Omitting this field can retain the thread's previous program. */
export function codexCyberAccessProgram(value: unknown): CodexCyberAccessProgram {
  return value === 'daybreakBlue' ? 'daybreakBlue' : 'standard'
}

/** A saved preference cannot confer access on a different model or account. */
export function codexDaybreakDescriptor(
  state: StructuredAgentSessionOptionState,
  options: readonly SessionOptionDescriptor[]
): SessionOptionDescriptor | null {
  if (state.record.agent !== 'codex') {
    return null
  }
  const tracked = state.record.values.cyberAccessProgram
  const model = options.find((row) => row.id === 'model')?.kind.currentValue
  const listed = typeof model === 'string' && state.verifiedModelIds?.includes(model)
  if (!tracked && !listed) {
    return null
  }
  const eligible = Boolean(
    listed &&
    !state.fallbackModel &&
    !state.catalogSignedOut &&
    state.catalog?.models.some((row) => row.id === model && row.supportsDaybreakBlue === true)
  )
  // A saved opt-in still needs an exit when the account loses access. Never offer a new one.
  const selected = codexCyberAccessProgram(tracked?.value)
  const clearOnly = !eligible && selected === 'daybreakBlue'
  return {
    id: 'cyberAccessProgram',
    label: 'Daybreak Blue',
    category: 'mode',
    transport: 'agent-session',
    settable: eligible || clearOnly,
    valueSource: clearOnly ? 'unknown' : eligible && tracked ? tracked.source : 'default',
    kind: {
      type: 'select',
      currentValue: selected,
      choices: [
        { value: 'standard', label: 'Off' },
        ...(eligible ? [{ value: 'daybreakBlue', label: 'Daybreak Blue' }] : [])
      ]
    }
  }
}
