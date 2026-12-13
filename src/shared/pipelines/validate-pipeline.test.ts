import { readFileSync } from 'node:fs'
import { stringify } from 'yaml'
import { describe, expect, it } from 'vitest'
import { validatePipeline } from './validate-pipeline'

const example = readFileSync(new URL('./__fixtures__/dev-review.yaml', import.meta.url), 'utf8')

describe('pipeline validation', () => {
  it('bounds malformed template diagnostics while retaining an invalid verdict', () => {
    const parsed = validatePipeline(
      example.replace('Implement {{inputs.task}}', '{{not-an-input}}'.repeat(4000))
    )
    expect(parsed.valid).toBe(false)
    expect(parsed.diagnostics).toHaveLength(32)
    expect(parsed.diagnostics[31]).toEqual({ path: '$', message: 'Additional diagnostics omitted' })
  })
  it('refuses invalid dependency graphs and incompatible formats at the offending path', () => {
    for (const [content, path] of [
      [example.replace('needs: []', 'needs: [watch-pr]'), 'stages[0].needs'],
      [example.replace('needs: [dev]', 'needs: [missing]'), 'stages[1].needs[0]'],
      [example.replace('needs: [review]', 'needs: [dev]'), 'stages[3].auto[0]'],
      [example.replace('version: 1', 'version: 2'), 'version'],
      [
        example.replace('inputs:', 'inputs:\n  __proto__: {type: string, required: false}'),
        'inputs.__proto__'
      ],
      [
        example.replace(
          'inputs:',
          'inputs:\n  true: {type: string, required: true}\n  "true": {type: boolean, required: false}'
        ),
        '$'
      ],
      [example.replace('effort: high', 'effort: high\n    typo: true'), 'stages[0].typo'],
      [example.replace('Implement {{inputs.task}}', '{{inputs.task'), 'stages[0].prompt'],
      [example.replace('Implement {{inputs.task}}', '}} {{inputs.task}}'), 'stages[0].prompt']
    ]) {
      const result = validatePipeline(content)
      expect(result.valid).toBe(false)
      expect(result.diagnostics.map((diagnostic) => diagnostic.path)).toContain(path)
    }
  })

  it('round-trips the reference stages and preserves literal text around adjacent templates', () => {
    const parsed = validatePipeline(
      example.replace(
        'Implement {{inputs.task}}',
        'Implement {{inputs.task}} then }{{ inputs.task }}{{inputs.task}}}'
      )
    )
    expect(parsed.valid).toBe(true)
    if (!parsed.valid) {
      throw new Error(JSON.stringify(parsed.diagnostics))
    }
    const roundTrip = validatePipeline(stringify(parsed.pipeline))
    expect(roundTrip.valid).toBe(true)
    if (!roundTrip.valid) {
      throw new Error(JSON.stringify(roundTrip.diagnostics))
    }
    expect(roundTrip.pipeline.stages.map(({ id, type, needs }) => ({ id, type, needs }))).toEqual([
      { id: 'dev', type: 'agent', needs: [] },
      { id: 'tests', type: 'command', needs: ['dev'] },
      { id: 'review', type: 'agent', needs: ['tests'] },
      { id: 'gate', type: 'gate', needs: ['review'] },
      { id: 'open-pr', type: 'action', needs: ['gate'] },
      { id: 'watch-pr', type: 'action', needs: ['open-pr'] }
    ])
    expect(roundTrip.pipeline.stages[1].onFailure).toEqual({
      fixWith: 'dev',
      rerun: ['tests'],
      maxAttempts: 2
    })
    expect(roundTrip.pipeline.stages[0]).toMatchObject({
      prompt: 'Implement {{inputs.task}} then }{{ inputs.task }}{{inputs.task}}}'
    })
    expect(roundTrip.pipeline.stages[2]).toEqual({
      id: 'review',
      type: 'agent',
      needs: ['tests'],
      agent: 'codex',
      model: 'gpt-5.1-codex-max',
      effort: 'high',
      permission: 'ask',
      worktree: 'current',
      prompt: 'Review {{stages.dev.result}}',
      output: 'review-findings/v1',
      review: { independence: 'fresh-session' }
    })
    expect(roundTrip.pipeline.triggers).toEqual([
      'manual',
      { on: 'agent-finished', startAt: 'dev' }
    ])
  })
})
