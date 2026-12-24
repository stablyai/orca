import { describe, expect, it } from 'vitest'
import {
  customEditorAgentPrompt,
  pluginCustomEditorContributionSchema as editorSchema
} from './plugin-custom-editor-contribution'
import { PLUGIN_EDITOR_AGENT_PROMPT_SINCE as SINCE } from '../manifest/plugin-schema-field-docs'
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

const manifestWith = (customEditors: unknown[], orca: string) => ({
  manifestVersion: 2,
  execution: 'sandboxed-ui',
  id: 'model-viewer',
  name: 'Model Viewer',
  version: '1.0.0',
  engines: { orca },
  pluginApi: 1,
  contributes: { customEditors },
  capabilities: []
})

describe('custom editor agentPrompt', () => {
  it('defaults to off and accepts boolean values only', () => {
    const parsedDefault = editorSchema.parse(baseEditor)
    expect(parsedDefault.agentPrompt).toBeUndefined()
    expect(customEditorAgentPrompt(parsedDefault)).toBe(false)
    expect(customEditorAgentPrompt(editorSchema.parse({ ...baseEditor, agentPrompt: true }))).toBe(
      true
    )
    expect(customEditorAgentPrompt(editorSchema.parse({ ...baseEditor, agentPrompt: false }))).toBe(
      false
    )
    for (const invalid of ['true', 1, null, {}]) {
      expect(editorSchema.safeParse({ ...baseEditor, agentPrompt: invalid }).success).toBe(false)
    }
  })

  it('requires the schema floor release when agentPrompt is declared', () => {
    expect(satisfiesOrcaEngineRange(PLUGIN_SCHEMA_NEWEST_SINCE, `>=${SINCE}`)).toBe(true)
    expect(pluginEngineFloor(editorSchema, { ...baseEditor, agentPrompt: true })).toEqual({
      version: SINCE,
      field: 'agentPrompt'
    })
    const withPrompt = [{ ...baseEditor, agentPrompt: true }]
    expect(parsePluginManifest(manifestWith(withPrompt, `>=${SINCE}`))).toMatchObject({ ok: true })
    expect(parsePluginManifest(manifestWith(withPrompt, '>=1.4.302'))).toMatchObject({ ok: false })
  })

  it('custom editor prompt outcomes reject content and inconsistent reasons', () => {
    const ok = (p: unknown) => eventSchemas.custom_editor_prompt_outcome.safeParse(p).success
    expect(ok({ action: 'send', target: 'existing', result: 'success' })).toBe(true)
    expect(
      ok({
        action: 'add_to_chat',
        target: 'existing',
        result: 'failed',
        failure_reason: 'permission'
      })
    ).toBe(true)
    const bad = [
      { action: 'send', target: 'existing', result: 'failed' },
      { action: 'send', target: 'existing', result: 'success', failure_reason: 'permission' },
      { action: 'send', target: 'existing', result: 'failed', failure_reason: 'Error: ENOENT /a' },
      { action: 'send', target: 'existing', result: 'success', prompt: 'change the bracket' },
      {
        action: 'add_to_chat',
        target: 'existing',
        result: 'failed',
        failure_reason: 'permission',
        prompt: 'x'
      }
    ]
    bad.forEach((p) => expect(ok(p)).toBe(false))
  })
})
