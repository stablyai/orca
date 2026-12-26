import { describe, expect, it } from 'vitest'
import { recognizeAgentProcessFromCommandLine } from './agent-process-recognition'

// Expectations follow deepai-code 0.3.61: `chat` opens its terminal interface, everything else serves or exits.
describe('DeepAI Code non-interactive command classification', () => {
  it.each([
    ['deepai-code chat', true],
    ['deepai-code.cmd chat', true],
    ['deepai-code --log-level info chat', true],
    ['deepai-code chat --worktree print-fix', true],
    ['deepai-code chat --resume "-p notes"', true],
    ['node /usr/local/bin/deepai-code chat', true],
    ['node C:\\npm\\node_modules\\deepai-code\\bin\\deepai-code.js chat', true],
    ['/opt/node_modules/@deepai-code/cli-linux-x64/deepai-code chat', true],
    ['deepai-code', false],
    ['deepai-code /home/me/chat', false],
    ['deepai-code serve --base-dir /data --port 46273 /work', false],
    ['deepai-code chat -p "fix the bug"', false],
    ['deepai-code chat --print="fix the bug"', false],
    ['deepai-code chat -cp "fix the bug"', false],
    ['deepai-code chat --help', false],
    ['node C:\\npm\\node_modules\\deepai-code\\bin\\deepai-code.js serve', false]
  ])('%s is an interactive TUI: %s', (commandLine, interactive) => {
    expect(recognizeAgentProcessFromCommandLine(commandLine)?.agent ?? null).toBe(
      interactive ? 'deepai-code' : null
    )
  })
})
