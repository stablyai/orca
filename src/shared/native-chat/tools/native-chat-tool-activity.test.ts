import { describe, expect, it } from 'vitest'
import { formatActiveToolLabel } from './native-chat-tool-activity'

describe('formatActiveToolLabel', () => {
  it('keeps replacement patterns and placeholder text in the preview literal', () => {
    const label = (preview: string): string =>
      formatActiveToolLabel({ key: 'runningPreview', toolName: 'bash', preview, isCommand: true })
    expect(label('echo $$')).toBe('Running echo $$')
    expect(label('echo $&')).toBe('Running echo $&')
    expect(label("echo $`$'")).toBe("Running echo $`$'")
    expect(label('echo {{toolName}}')).toBe('Running echo {{toolName}}')
  })

  it('fills both placeholders for named tools', () => {
    expect(
      formatActiveToolLabel({
        key: 'runningNamedPreview',
        toolName: 'grep',
        preview: '$$ {{toolName}}',
        isCommand: false
      })
    ).toBe('Running grep $$ {{toolName}}')
  })
})
