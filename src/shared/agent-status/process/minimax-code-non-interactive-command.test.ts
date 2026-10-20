import { describe, expect, it } from 'vitest'
import { recognizeAgentProcessFromCommandLine } from './agent-process-recognition'

describe('MiniMax Code non-interactive command classification', () => {
  it.each([
    ['mcode', true],
    ['mcode -- "exec the release plan"', true],
    ['mcode --continue', true],
    ['node /usr/local/lib/node_modules/@minimax-ai/code/cli.js', true],
    ['mcode exec fix the bug', false],
    ['mcode acp', false],
    ['mcode --session sample exec --help', false],
    ['mcode --session=sample acp', false],
    ['mcode --session -- exec --help', false],
    ['mcode -c update', false],
    ['node /usr/local/lib/node_modules/@minimax-ai/code/cli.js acp', false]
  ])('%s is an interactive TUI: %s', (commandLine, interactive) => {
    expect(recognizeAgentProcessFromCommandLine(commandLine)?.agent ?? null).toBe(
      interactive ? 'minimax-code' : null
    )
  })
})
