import type { SessionOptionDescriptor } from '../../../native-chat/input/native-chat-session-options'
import type { StructuredAgentSessionOptionState } from '../structured-agent-session-options'

export function modelProviderDescriptor(
  state: StructuredAgentSessionOptionState
): SessionOptionDescriptor | undefined {
  const { modelProvider } = state
  const choices = modelProvider?.choices.filter((choice) => choice.value) ?? []
  if (modelProvider && choices.length > 0) {
    return {
      id: 'modelProvider',
      label: 'Provider',
      category: 'model_config',
      kind: {
        type: 'select',
        currentValue: modelProvider.current,
        choices
      },
      valueSource: 'reported',
      transport: 'agent-session',
      settable: choices.some((choice) => choice.value !== modelProvider.current)
    }
  }
  return undefined
}
