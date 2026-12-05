import type { AgentSessionOptionCatalog } from './agent-session-option-catalog-types'
import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'

export const GEMINI_SESSION_OPTION_CATALOG: AgentSessionOptionCatalog = {
  models: [
    { id: 'auto', label: 'Auto', isDefault: true, options: [] },
    { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro Preview', options: [] },
    { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', options: [] },
    { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash Lite', options: [] },
    { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', options: [] },
    { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', options: [] },
    { id: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash', options: [] },
    { id: 'gemini-2.0-flash-thinking', label: 'Gemini 2.0 Flash Thinking', options: [] },
    { id: 'gemini-2.0-pro-exp', label: 'Gemini 2.0 Pro Exp', options: [] },
    { id: 'gemini-1.5-pro', label: 'Gemini 1.5 Pro', options: [] },
    { id: 'gemini-1.5-flash', label: 'Gemini 1.5 Flash', options: [] },
    { id: 'gemini-3-pro-preview', label: 'Gemini 3 Pro Preview', options: [] },
    { id: 'gemini-3-flash-preview', label: 'Gemini 3 Flash Preview', options: [] }
  ],
  modelApply: {
    ...agentChoiceCliApply(
      'gemini',
      [
        {
          kind: 'value',
          names: ['-m', '--model'],
          lift: 'separate-and-long-equals'
        }
      ],
      '-m'
    ),
    midSession: { kind: 'agent-picker', command: '/model' }
  }
}
