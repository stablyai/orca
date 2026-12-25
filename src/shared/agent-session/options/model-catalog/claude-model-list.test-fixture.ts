export function claudeModelListing(models: unknown[]): string {
  return `${JSON.stringify({
    type: 'control_response',
    response: { subtype: 'success', response: { models } }
  })}\n`
}

/** list_models shapes whose picker value adds a `[1m]` its resolvedModel drops, and the `[id, label, isDefault]`
 *  rows every Claude listing parser must give: a gateway 1M route that is the default, a direct 1M pick,
 *  2.1.352's replaceBuiltInOptions picker, which names a 1M row like its plain model, and 2.1.358's labelled
 *  options beside ANTHROPIC_DEFAULT_*_MODEL aliases, for the same models and for models only an alias runs. */
export const CLAUDE_WINDOW_SUFFIX_LISTINGS: {
  models: unknown[]
  rows: [string, string, boolean][]
}[] = [
  {
    models: [
      {
        value: 'default',
        displayName: 'Default (recommended)',
        resolvedModel: 'gateway/claude/claude-opus-5-5'
      },
      {
        value: 'gateway/claude/claude-opus-5-5[1m]',
        displayName: 'Claude Opus 5.5',
        resolvedModel: 'gateway/claude/claude-opus-5-5'
      },
      {
        value: 'gateway/codex/gpt-6.3-astra',
        displayName: 'GPT-6.3 Astra',
        resolvedModel: 'gateway/codex/gpt-6.3-astra'
      },
      { value: 'opus', displayName: 'Opus', resolvedModel: 'claude-opus-5-5' }
    ],
    rows: [
      ['gateway/claude/claude-opus-5-5[1m]', 'Opus 5.5 (1M context)', true],
      ['gateway/codex/gpt-6.3-astra', 'GPT-6.3 Astra', false],
      ['claude-opus-5-5', 'Opus 5.5', false],
      ['opus', 'Opus', false]
    ]
  },
  {
    models: [
      {
        value: 'default',
        displayName: 'Default (recommended)',
        resolvedModel: 'claude-opus-5-5'
      },
      {
        value: 'claude-opus-5-5[1m]',
        displayName: 'Claude Opus 5.5',
        resolvedModel: 'claude-opus-5-5'
      },
      { value: 'opus', displayName: 'Opus', resolvedModel: 'claude-opus-5-5' },
      {
        value: 'claude-sonnet-5[1m]',
        displayName: 'Sonnet 5 (1M context)',
        resolvedModel: 'claude-sonnet-5'
      },
      { value: 'claude-sonnet-5', displayName: 'Claude Sonnet 5' }
    ],
    rows: [
      ['claude-opus-5-5[1m]', 'Opus 5.5 (1M context)', false],
      ['claude-opus-5-5', 'Opus 5.5', true],
      ['claude-sonnet-5[1m]', 'Sonnet 5 (1M context)', false],
      ['claude-sonnet-5', 'Sonnet 5', false],
      ['opus', 'Opus', false]
    ]
  },
  {
    models: [
      { value: 'default', displayName: 'Default (recommended)', resolvedModel: 'claude-opus-5-5' },
      { value: 'claude-opus-5-5[1m]', displayName: 'Opus 5.5', resolvedModel: 'claude-opus-5-5' },
      { value: 'claude-opus-5-5', displayName: 'Opus 5.5', resolvedModel: 'claude-opus-5-5' },
      { value: 'claude-sonnet-5[1m]', displayName: 'Sonnet 5', resolvedModel: 'claude-sonnet-5' }
    ],
    rows: [
      ['claude-opus-5-5[1m]', 'Opus 5.5 (1M context)', false],
      ['claude-opus-5-5', 'Opus 5.5', true],
      ['claude-sonnet-5[1m]', 'Sonnet 5 (1M context)', false]
    ]
  },
  {
    models: [
      {
        value: 'default',
        displayName: 'Default (recommended)',
        resolvedModel: 'custom-provider/claude-opus-5-6'
      },
      {
        value: 'custom-provider/claude-opus-5-6[1m]',
        displayName: 'Claude Opus 5.6 · Custom',
        resolvedModel: 'custom-provider/claude-opus-5-6'
      },
      {
        value: 'custom-provider/claude-sonnet-5-6[1m]',
        displayName: 'Claude Sonnet 5.6 · Custom',
        resolvedModel: 'custom-provider/claude-sonnet-5-6'
      },
      {
        value: 'custom-provider/claude-fable-5-2[1m]',
        displayName: 'Claude Fable 5.2 · Custom',
        resolvedModel: 'custom-provider/claude-fable-5-2'
      },
      {
        value: 'custom-provider/claude-haiku-5-5[1m]',
        displayName: 'Claude Haiku 5.5 · Custom',
        resolvedModel: 'custom-provider/claude-haiku-5-5'
      },
      {
        value: 'opus',
        displayName: 'Claude Opus 5.6 · Custom (Opus)',
        resolvedModel: 'custom-provider/claude-opus-5-6'
      },
      {
        value: 'sonnet',
        displayName: 'Claude Sonnet 5.6 · Custom (Sonnet)',
        resolvedModel: 'custom-provider/claude-sonnet-5-6'
      },
      {
        value: 'haiku',
        displayName: 'Claude Haiku 5.5 · Custom (Haiku)',
        resolvedModel: 'custom-provider/claude-haiku-5-5'
      },
      {
        value: 'fable',
        displayName: 'Claude Fable 5.2 · Custom (Fable)',
        resolvedModel: 'custom-provider/claude-fable-5-2'
      }
    ],
    rows: [
      ['custom-provider/claude-opus-5-6[1m]', 'Opus 5.6 · Custom', true],
      ['custom-provider/claude-sonnet-5-6[1m]', 'Sonnet 5.6 · Custom', false],
      ['custom-provider/claude-fable-5-2[1m]', 'Fable 5.2 · Custom', false],
      ['custom-provider/claude-haiku-5-5[1m]', 'Haiku 5.5 · Custom', false],
      ['opus', 'Opus 5.6 · Custom (Opus)', false],
      ['sonnet', 'Sonnet 5.6 · Custom (Sonnet)', false],
      ['haiku', 'Haiku 5.5 · Custom (Haiku)', false],
      ['fable', 'Fable 5.2 · Custom (Fable)', false]
    ]
  },
  {
    models: [
      {
        value: 'default',
        displayName: 'Default (recommended)',
        resolvedModel: 'gateway/claude-opus-5-6'
      },
      { value: 'opus', displayName: 'My Opus', resolvedModel: 'gateway/claude-opus-5-6' },
      {
        value: 'gateway/claude-opus-5-6',
        displayName: 'Team Opus',
        resolvedModel: 'gateway/claude-opus-5-6'
      },
      { value: 'haiku', displayName: 'My Haiku', resolvedModel: 'gateway/claude-haiku-5-5' },
      { value: 'gateway/x-1', displayName: 'Team X', resolvedModel: 'gateway/x-1' },
      { value: 'sonnet[1m]', displayName: 'sonnet[1m]', resolvedModel: 'gateway/x-1[1m]' }
    ],
    rows: [
      ['gateway/claude-opus-5-6', 'Team Opus', true],
      ['gateway/claude-haiku-5-5', 'Gateway Claude Haiku 5.5', false],
      ['gateway/x-1', 'Team X', false],
      ['gateway/x-1[1m]', 'Gateway X 1 (1M context)', false],
      ['opus', 'My Opus', false],
      ['haiku', 'My Haiku', false],
      ['sonnet[1m]', 'sonnet[1m]', false]
    ]
  }
]
