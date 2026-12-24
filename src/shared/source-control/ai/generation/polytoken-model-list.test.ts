import { expect, it } from 'vitest'
import { parsePolytokenModelList } from './polytoken-model-list'
import { planCommitMessageGeneration } from './commit-message-plan'

it('uses only advertised effort and thinking selectors, even for Codex models', () => {
  const models = parsePolytokenModelList(
    JSON.stringify({
      default_model: 'codex/gpt-6',
      models: [
        {
          name: 'codex/gpt-6',
          reasoning: { default_level: 'max' },
          selectable: ['codex/gpt-6', 'codex/gpt-6(max)', 'other(high)']
        },
        {
          name: 'demo',
          reasoning: { type: 'thinking' },
          selectable: ['demo', 'demo(t)', 'demo(none)']
        },
        { name: 'demo' },
        null
      ]
    })
  )
  expect(models).toMatchObject([
    {
      id: 'codex/gpt-6',
      isDefault: true,
      defaultThinkingLevel: 'max',
      thinkingLevels: [{ id: 'max' }]
    },
    { id: 'demo', thinkingLevels: [{ id: 't' }, { id: 'none' }] }
  ])
  expect(parsePolytokenModelList('not json')).toEqual([])
  expect(parsePolytokenModelList(`${'['.repeat(50)}${']'.repeat(50)}`)).toEqual([])
  const plan = planCommitMessageGeneration(
    { agentId: 'polytoken', model: 'codex/gpt-6', thinkingLevel: 'max' },
    'diff'
  )
  expect(plan).toMatchObject({
    ok: true,
    plan: {
      binary: 'polytoken',
      stdinPayload: 'diff',
      args: expect.arrayContaining(['exec', '--model', 'codex/gpt-6(max)'])
    }
  })
})
