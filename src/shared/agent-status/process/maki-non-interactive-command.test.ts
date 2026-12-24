import { describe, expect, it } from 'vitest'
import { recognizeAgentProcessFromCommandLine } from './agent-process-recognition'

// Expectations follow maki 0.8.2 run in a PTY: which forms open the TUI and which exit or serve a protocol.
describe('Maki non-interactive command classification', () => {
  it.each([
    ['maki', true],
    ['maki --yolo -- models', true],
    ['maki -- --print looks odd', true],
    ['maki fix the usage report', true],
    ['maki --output-format json hi', true],
    ['maki --settings models -- hi', true],
    ['maki --system-prompt Use models wisely', true],
    ['maki --system-prompt Use models wisely -- hi', true],
    ['maki --add-dir /tmp/AI models -- hi', true],
    ['maki acp', false],
    ['maki --yolo session list', false],
    ['maki -m anthropic/claude-sonnet-5 models', false],
    ['maki --model=anthropic/claude-sonnet-5 acp', false],
    ['maki --effort high models', false],
    ['maki --allowed-tools read models', false],
    ['maki --append-system-prompt "Be concise" acp', false],
    ['maki --append-system-prompt="Be concise" acp', false],
    ['maki index -- README.md', false],
    ['maki fix this bug --print', false]
  ])('%s is an interactive TUI: %s', (commandLine, interactive) => {
    expect(recognizeAgentProcessFromCommandLine(commandLine)?.agent ?? null).toBe(
      interactive ? 'maki' : null
    )
  })
})
