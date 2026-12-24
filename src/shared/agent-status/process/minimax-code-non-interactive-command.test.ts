import { describe, expect, it } from 'vitest'
import { recognizeAgentProcessFromCommandLine } from './agent-process-recognition'

// Expectations follow mcode 0.8.3 run in a PTY: which forms open the TUI and which exit as one-shots.
describe('MiniMax Code non-interactive command classification', () => {
  it.each([
    ['mcode', true],
    ['mcode.cmd', true],
    ['mcode.ps1', true],
    ['minimax-code', true],
    ['mcode -- "exec the release plan"', true],
    ['mcode --continue', true],
    ['mcode init', true],
    ['mcode provider', true],
    ['mcode "fix bug" -m minimax/m3', true],
    ['mcode -m minimax/m3 --session abc "fix it"', true],
    ['node /usr/local/lib/node_modules/@minimax-ai/code/cli.js', true],
    ['node /usr/local/lib/node_modules/@minimax/code/cli.js', true],
    ['node --require /tmp/cli.js /usr/local/lib/node_modules/@minimax-ai/code/cli.js', true],
    ['mcode acp', false],
    ['mcode.cmd acp', false],
    ['mcode.ps1 acp', false],
    ['mcode exec fix the bug', false],
    ['mcode -- logout', false],
    ['mcode -m minimax/m3 exec hi', false],
    ['mcode --ptc acp', false],
    ['mcode --session sample exec --help', false],
    ['mcode --session -- exec --help', false],
    ['mcode provider list', false],
    ['mcode app-server --stdio', false],
    ['mcode --version', false],
    ['mcode "fix bug" --help', false],
    ['mcode "fix bug" -V', false],
    ['mcode init --help', false],
    ['node /usr/local/lib/node_modules/@minimax-ai/code/cli.js acp', false],
    ['node /usr/local/lib/node_modules/@minimax/code/cli.js acp', false],
    ['node --require /tmp/cli.js /usr/local/lib/node_modules/@minimax-ai/code/cli.js acp', false],
    ['node --require /tmp/cli.js /usr/local/lib/node_modules/@minimax/code/cli.js acp', false]
  ])('%s is an interactive TUI: %s', (commandLine, interactive) => {
    expect(recognizeAgentProcessFromCommandLine(commandLine)?.agent ?? null).toBe(
      interactive ? 'minimax-code' : null
    )
  })
})
