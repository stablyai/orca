import { describe, expect, it } from 'vitest'
import { recognizeAgentProcessFromCommandLine } from './agent-process-recognition'

describe('Gajae Code terminal detection', () => {
  it('tracks explicit interactive launches but not ACP or print mode', () => {
    expect(recognizeAgentProcessFromCommandLine('gjc launch --model acp')?.agent).toBe('gajae-code')
    expect(recognizeAgentProcessFromCommandLine('gjc -- --print')?.agent).toBe('gajae-code')
    expect(recognizeAgentProcessFromCommandLine('gjc launch -p hello')).toBeNull()
    expect(recognizeAgentProcessFromCommandLine('gjc --mode=acp')).toBeNull()
    expect(recognizeAgentProcessFromCommandLine('gjc acp')).toBeNull()
    expect(recognizeAgentProcessFromCommandLine('gjc --list-models')).toBeNull()
    expect(recognizeAgentProcessFromCommandLine('gjc update')).toBeNull()
    expect(recognizeAgentProcessFromCommandLine('gjc --version')).toBeNull()
  })
})
