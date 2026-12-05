import type { CommitMessageAgentSpec } from './commit-message-agent-spec'

export const GEMINI_COMMIT_MESSAGE_AGENT_SPEC: CommitMessageAgentSpec = {
  id: 'gemini',
  modelFlag: [{ aliases: ['--model', '-m'] }],
  effortFlag: [],
  label: 'Gemini CLI',
  binary: 'gemini',
  promptDelivery: 'stdin',
  buildArgs: ({ model }) => ['-p', ...(model && model !== 'auto' ? ['-m', model] : [])],
  singletonOptions: [['--model'], ['-m']],
  modelSource: 'static',
  models: [
    { id: 'auto', label: 'Auto' },
    { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
    { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' }
  ],
  defaultModelId: 'auto'
}
