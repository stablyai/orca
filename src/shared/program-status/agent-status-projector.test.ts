import { describe, expect, it } from 'vitest'
import { createTerminalAgentStatusProcessor } from './terminal-agent-status-processor'

describe('OSC 7501 app normalization', () => {
  it('projects an explicit app=traecli report as trae', () => {
    const payload = createTerminalAgentStatusProcessor()(
      '\x1b]7501;state=working:app=traecli\x1b\\'
    ).payloads.at(-1)

    expect(payload).toMatchObject({ state: 'working', agentType: 'trae' })
  })
})
