import { describe, expect, it } from 'vitest'
import {
  customEditorAgentPrompt,
  pluginCustomEditorContributionSchema
} from './plugin-custom-editor-contribution'
import { PLUGIN_EDITOR_AGENT_PROMPT_SINCE } from '../manifest/plugin-schema-field-docs'
import { PLUGIN_SCHEMA_NEWEST_SINCE } from '../installation/plugin-host-version'
import { satisfiesOrcaEngineRange } from '../manifest/plugin-manifest-engine-range'
import { pluginEngineFloor } from '../manifest/plugin-engine-floor'
import { parsePluginManifest } from '../manifest/plugin-manifest'
import { eventSchemas } from '../../telemetry/telemetry-event-registry'

const baseEditor = {
  id: 'model-viewer',
  title: 'Model Viewer',
  extensions: ['.step'],
  entry: 'editor/index.html'
}

function manifestWith(customEditors: unknown[], orcaRange: string): Record<string, unknown> {
  return {
    manifestVersion: 2,
    execution: 'sandboxed-ui',
    id: 'model-viewer',
    name: 'Model Viewer',
    version: '1.0.0',
    engines: { orca: orcaRange },
    pluginApi: 1,
    contributes: { customEditors },
    capabilities: []
  }
}

describe('custom editor agentPrompt', () => {
  it('defaults to off and accepts boolean values only', () => {
    const parsedDefault = pluginCustomEditorContributionSchema.parse(baseEditor)
    expect(parsedDefault.agentPrompt).toBeUndefined()
    expect(customEditorAgentPrompt(parsedDefault)).toBe(false)

    const parsedEnabled = pluginCustomEditorContributionSchema.parse({
      ...baseEditor,
      agentPrompt: true
    })
    expect(parsedEnabled.agentPrompt).toBe(true)
    expect(customEditorAgentPrompt(parsedEnabled)).toBe(true)

    const parsedDisabled = pluginCustomEditorContributionSchema.parse({
      ...baseEditor,
      agentPrompt: false
    })
    expect(customEditorAgentPrompt(parsedDisabled)).toBe(false)

    for (const invalid of ['true', 1, null, {}]) {
      expect(
        pluginCustomEditorContributionSchema.safeParse({ ...baseEditor, agentPrompt: invalid })
          .success
      ).toBe(false)
    }
  })

  it('requires the schema floor release when agentPrompt is declared', () => {
    expect(
      satisfiesOrcaEngineRange(PLUGIN_SCHEMA_NEWEST_SINCE, `>=${PLUGIN_EDITOR_AGENT_PROMPT_SINCE}`)
    ).toBe(true)

    expect(
      pluginEngineFloor(pluginCustomEditorContributionSchema, {
        ...baseEditor,
        agentPrompt: true
      })
    ).toEqual({
      version: PLUGIN_EDITOR_AGENT_PROMPT_SINCE,
      field: 'agentPrompt'
    })

    const allowed = parsePluginManifest(
      manifestWith([{ ...baseEditor, agentPrompt: true }], `>=${PLUGIN_EDITOR_AGENT_PROMPT_SINCE}`)
    )
    expect(allowed).toMatchObject({ ok: true })

    const floorTooLow = parsePluginManifest(
      manifestWith([{ ...baseEditor, agentPrompt: true }], '>=1.4.302')
    )
    expect(floorTooLow).toMatchObject({ ok: false })
  })

  it('custom editor prompt outcomes reject content and inconsistent reasons', () => {
    expect(
      eventSchemas.custom_editor_prompt_outcome.safeParse({
        action: 'send',
        target: 'existing',
        result: 'success'
      }).success
    ).toBe(true)

    expect(
      eventSchemas.custom_editor_prompt_outcome.safeParse({
        action: 'add_to_chat',
        target: 'existing',
        result: 'failed',
        failure_reason: 'permission'
      }).success
    ).toBe(true)

    const rejected = [
      { action: 'send', target: 'existing', result: 'failed' },
      { action: 'send', target: 'existing', result: 'success', failure_reason: 'permission' },
      {
        action: 'send',
        target: 'existing',
        result: 'failed',
        failure_reason: 'Error: ENOENT /Users/alice/model.step'
      },
      {
        action: 'send',
        target: 'existing',
        result: 'success',
        prompt: 'change the bracket thickness'
      },
      {
        action: 'add_to_chat',
        target: 'existing',
        result: 'failed',
        failure_reason: 'permission',
        prompt: 'change the bracket thickness'
      }
    ]
    for (const payload of rejected) {
      expect(eventSchemas.custom_editor_prompt_outcome.safeParse(payload).success).toBe(false)
    }
  })
})
