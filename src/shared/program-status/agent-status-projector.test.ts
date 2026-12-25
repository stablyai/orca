import { describe, expect, it } from 'vitest'
import { createProgramStatusProjector } from './agent-status-projector'

describe('program status app ids', () => {
  it.each([
    ['qodercli', 'qoder'],
    ['qoderclicn', 'qoder-cn'],
    ['vibe', 'mistral-vibe']
  ])('maps OSC 7501 app=%s to agentType %s', (app, agentType) => {
    const { payloads } = createProgramStatusProjector(() => 1_700_000_000_000).process(
      `\x1b]7501;state=working:app=${app}\x07`
    )
    expect(payloads[0]?.payload.agentType).toBe(agentType)
  })
})
