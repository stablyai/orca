import { describe, expect, it } from 'vitest'
import {
  agentToolDisplayName,
  agentToolPreviewInput,
  formatAgentToolPreviewLine
} from './agent-tool-preview'
import { formatAgentToolPreview } from './agent-row-tool-preview'

describe('agent-tool-preview', () => {
  it('handles non-string toolName and toolInput runtime payloads without throwing', () => {
    const malformedPayloads: unknown[] = [{ command: 'ls' }, ['a', 'b'], 42, true, null, undefined]
    for (const payload of malformedPayloads) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test intentionally injects unvalidated runtime wire payloads to verify the string guard.
      const asString = payload as string
      expect(agentToolDisplayName(asString)).toBe('')
      expect(agentToolPreviewInput({ toolName: 'Bash', toolInput: asString }, false)).toBe('')
      expect(agentToolPreviewInput({ toolName: asString, toolInput: 'ls' }, false)).toBe('')
      expect(agentToolPreviewInput({ toolName: asString, toolInput: '  bare  ' }, true)).toBe(
        'bare'
      )
      expect(formatAgentToolPreviewLine({ toolName: 'Bash', toolInput: asString }, false)).toBe(
        'Bash'
      )
      expect(formatAgentToolPreviewLine({ toolName: asString, toolInput: asString }, true)).toBe('')
    }
  })

  it('shows a permission ask the full path of a program named orca', () => {
    const entry = { toolName: 'Bash', toolInput: '/work/repo/tools/orca bot list' }
    expect(agentToolPreviewInput(entry, false)).toBe('/work/repo/tools/orca bot list')
    expect(formatAgentToolPreview(entry, 'waiting')).toBe('Bash: /work/repo/tools/orca bot list')
    expect(formatAgentToolPreview(entry, 'working')).toBe('Bash: orca bot list')
  })
})
