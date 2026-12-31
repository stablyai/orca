import type { JsonObject } from './json-lines.ts'

export const CLAUDE_MODEL = 'claude-opus-5-5'
export const CLAUDE_CONTEXT_WINDOW = 200_000

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
const CAPABILITIES = ['interrupt_receipt_v1', 'interrupt_cancel_queued_v1', 'msg_lifecycle_v1']

function model(value: string, resolvedModel: string, displayName: string): JsonObject {
  return {
    value,
    resolvedModel,
    displayName,
    description: 'Simulated by the native chat lab',
    supportsEffort: true,
    supportedEffortLevels: EFFORTS,
    supportsFastMode: value !== 'haiku',
    supportsAutoMode: true
  }
}

export const CLAUDE_INITIALIZE = {
  commands: [
    { name: 'compact', description: 'Compact the conversation', argumentHint: '', builtin: true },
    { name: 'review', description: 'Review the current changes', argumentHint: '[path]' },
    { name: 'goal', description: 'Set a goal to keep working towards', argumentHint: '<goal>' }
  ],
  models: [
    model('default', CLAUDE_MODEL, 'Default (recommended)'),
    model('sonnet', 'claude-sonnet-5-5', 'Sonnet'),
    model('haiku', 'claude-haiku-5-5', 'Haiku')
  ],
  account: {
    tokenSource: 'claude.ai',
    apiProvider: 'firstParty',
    email: 'lab@example.invalid',
    subscriptionType: 'max'
  },
  fast_mode_state: 'off',
  capabilities: CAPABILITIES,
  agents: [],
  output_style: 'default',
  available_output_styles: ['default']
}

/** The model a picked name stands for. */
export function claudeModelId(picked: string): string {
  const known = CLAUDE_INITIALIZE.models.find((entry) => entry.value === (picked || 'default'))
  return typeof known?.resolvedModel === 'string' ? known.resolvedModel : picked
}

export function claudeInit(model: string, permissionMode: string): JsonObject {
  return {
    cwd: process.cwd(),
    tools: [],
    mcp_servers: [
      { name: 'design-notes', status: 'connected' },
      { name: 'issue-tracker', status: 'needs-auth' }
    ],
    model,
    permissionMode,
    slash_commands: CLAUDE_INITIALIZE.commands.map((command) => command.name),
    apiKeySource: 'none',
    claude_code_version: '2.1.326',
    output_style: 'default',
    agents: [],
    skills: [],
    plugins: [],
    capabilities: CAPABILITIES,
    fast_mode_state: 'off'
  }
}
