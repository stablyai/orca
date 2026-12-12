import { expect, it } from 'vitest'
import { recognizeAgentProcessFromCommandLine } from './agent-process-recognition'

// Process tables flatten argv, so inline source and script arguments appear as bare tokens.
it.each([
  ['python3 /Users/me/.local/share/uv/tools/kimi-cli/bin/kimi -m kimi-k2', 'kimi'],
  ['sh -c cd /work/codex && make', null],
  ['node server.js --root /Users/me/src/claude', null],
  ['pwsh -NoProfile -ExecutionPolicy Bypass -File C:\\bin\\claude.ps1', 'claude'],
  ['sh - /usr/local/bin/claude', 'claude'],
  ['bash -oe pipefail /usr/local/bin/claude', 'claude'],
  ['python3 -I -c import hermes_bootstrap; hermes_bootstrap.main()', 'hermes']
])('reads only the interpreter entrypoint of %s', (commandLine, agent) => {
  expect(recognizeAgentProcessFromCommandLine(commandLine)?.agent ?? null).toBe(agent)
})

// Headless flags belong to the agent's own argv, never to the interpreter options before its entrypoint.
it.each([
  ['sh -p /usr/local/bin/claude', 'claude'],
  ['bash -o json /usr/local/bin/qodercli', 'qoder'],
  ['node -- /usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js --print hi', null],
  ['sh -- /usr/local/bin/claude -p hi', null],
  ['node -- /usr/local/lib/node_modules/@zcode/cli/dist/zcode.cjs --prompt hi', null],
  ['sh /usr/local/bin/dsb -p hi', null],
  ['sh /usr/local/bin/dsb', 'dsb'],
  ['node /usr/lib/node_modules/@innocarpe/deepseek-build/npm/bin/dsb.js -p hi', null],
  ['node /usr/lib/node_modules/@innocarpe/deepseek-build/npm/bin/dsb.js', 'dsb'],
  ['node /usr/local/lib/node_modules/@deepseek-ai/dsh/lib/bin.js web', null],
  ['node /usr/local/lib/node_modules/@deepseek-ai/dsh/lib/bin.js', 'dsh'],
  ['node -- /usr/local/lib/node_modules/@minimax-ai/code/cli.js acp', null]
])('filters headless flags only after the interpreter entrypoint of %s', (commandLine, agent) => {
  expect(recognizeAgentProcessFromCommandLine(commandLine)?.agent ?? null).toBe(agent)
})

it.each([
  ['& "C:\\Program Files\\Anthropic\\claude.exe" --model fast', 'claude'],
  ["& 'C:\\Program Files\\codex\\codex.exe' --model x", 'codex']
])('recognizes the program behind PowerShell & in %s', (commandLine, agent) => {
  expect(recognizeAgentProcessFromCommandLine(commandLine)?.agent ?? null).toBe(agent)
})

it.each([
  ['node /opt/OpenWorkBuddy/cli.js -C "/work/my project"', 'openworkbuddy'],
  ['node C:\\tools\\node_modules\\openworkbuddy\\cli.js --model run', 'openworkbuddy'],
  ['node /other/cli.js', null],
  ['aijentrawork.exe', 'openworkbuddy'],
  ['openworkbuddy resume cli_123', 'openworkbuddy'],
  ['openworkbuddy resume cli_123 summarize', null],
  ['openworkbuddy --workspace /work "review this"', null],
  ['openworkbuddy -- --help', null],
  ['node /opt/OpenWorkBuddy/cli.js run task', null]
])('distinguishes OpenWorkBuddy interactive sessions from one-shot tasks: %s', (line, agent) => {
  expect(recognizeAgentProcessFromCommandLine(line)?.agent ?? null).toBe(agent)
})
