import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { decodePipelineJson, digestPipelineJson, encodePipelineJson } from './canonical-json'
import { assertDataValue } from './data-schema'
import { compileWorkflow, decodeWorkflowDraft } from './workflow-compiler'
import { WorkflowProfilePins, WorkflowRegistrySnapshotBody } from './workflow-contract'

it('compiles the approved ADR draft to the pinned envelope bytes', () => {
  const source = readFileSync(
    new URL('../../../../docs/configurable-pipelines-lifecycle-design.md', import.meta.url),
    'utf8'
  )
  const blocks = [...source.matchAll(/^```json\n([\s\S]*?)\n```$/gm)].map((match) =>
    JSON.parse(match[1])
  )
  const recipe = blocks.find((block) => block.expectedPreview)
  const exemplar = blocks.find((block) => block.body?.plan)
  const manifest = blocks.find((block) => block.body?.executor)
  const { planFixturePointer: _pointer, ...rawDraft } = recipe.draft
  const draft = decodeWorkflowDraft(encodePipelineJson({ ...rawDraft, plan: exemplar.body.plan }))
  const compiled = compileWorkflow(
    draft,
    1,
    {
      id: recipe.compilerProfile.id,
      schemaVersion: 3,
      pins: WorkflowProfilePins.parse(recipe.compilerProfile.pins)
    },
    {
      body: WorkflowRegistrySnapshotBody.parse(recipe.registrySnapshotBody),
      digest: '2b225cc686376d09735cf4aae2a6fcd1277e148d75823029dccaeac78265370a'
    },
    {
      validateOperation(stage, pin) {
        expect(pin).toEqual({
          id: manifest.body.id,
          revision: manifest.body.revision,
          digest: digestPipelineJson(manifest.body)
        })
        expect(stage.target.namespace).toBe(manifest.body.intent.namespace)
      }
    }
  )
  expect(compiled.digest).toBe('8891e272b0c55a7947850f2e8f95d5d184760ae9b81176e01b0523ad14f6d0db')
  expect(compiled).toEqual(exemplar)
  const missingText = { severity: 2 }
  expect(() =>
    assertDataValue(
      missingText,
      compiled.body.plan.stages[0].outputSchema,
      compiled.body.plan.$defs
    )
  ).toThrow('pipeline_input_invalid')
})

it('preserves integer token and decoded name evidence before canonical hashing', () => {
  const value = decodePipelineJson('{"2":-0,"10":[2,1],"a":9007199254740991}')
  expect(encodePipelineJson(value)).toBe('{"10":[2,1],"2":0,"a":9007199254740991}')
  expect(digestPipelineJson(value)).toBe(
    '4b3e3dfcf67de9ae46dbf4a5272b4c2f69e9e43efa1ef7863b41908ff1665103'
  )
  expect(() => decodePipelineJson('{"n":1,"\\u006e":2}')).toThrow('duplicate_key')
  for (const number of ['1e0', '1.0', '9007199254740992', '-9007199254740992']) {
    expect(() => decodePipelineJson(`{"n":${number}}`)).toThrow('invalid_number')
  }
  expect(() => decodePipelineJson('{"s":"\\ud800"}')).toThrow('invalid_unicode_scalar')
})
