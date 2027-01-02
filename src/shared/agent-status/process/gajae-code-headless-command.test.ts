import { describe, expect, it } from 'vitest'
import {
  isAgentForegroundWrapperProcess,
  recognizeAgentProcessFromCommandLine
} from './agent-process-recognition'
import { getAgentLabel } from '../title/agent-title-identity'
import { resolveTerminalTitleAgentType } from '../title/terminal-title-agent-type'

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
    expect(recognizeAgentProcessFromCommandLine('gjc fix --print tests')?.agent).toBe('gajae-code')
  })
})

describe('Gajae Code terminal titles', () => {
  it('leaves a title that only mentions gjc to the agent it names', () => {
    expect(resolveTerminalTitleAgentType('OpenCode | fix gjc wrapper')).toBe('opencode')
    expect(resolveTerminalTitleAgentType('Antigravity - gjc')).toBe('antigravity')
    expect(resolveTerminalTitleAgentType('Claude Code: fix gjc')).toBe('claude')
    expect(getAgentLabel('Claude Code: fix gjc')).toBe('Claude Code')
    expect(resolveTerminalTitleAgentType('⠋ gjc')).toBe('gajae-code')
    expect(getAgentLabel('⠋ gjc')).toBe('Gajae Code')
    expect(resolveTerminalTitleAgentType('GJC: test | ✦  output')).toBe('gajae-code')
    expect(getAgentLabel('GJC: test | ✦  output')).toBe('Gajae Code')
    expect(resolveTerminalTitleAgentType('✦  output')).toBe('gemini')
  })
})

describe('Gajae Code installed by npm or bun', () => {
  const PACKAGE = '@gajae-code/coding-agent/bin/gjc.js'

  it.each([
    `bun C:\\Users\\dev\\AppData\\Roaming\\npm\\node_modules\\@gajae-code\\coding-agent\\bin\\gjc.js`,
    `"C:\\Program Files\\bun\\bun.exe" C:\\Users\\dev\\.bun\\install\\global\\node_modules\\@gajae-code\\coding-agent\\bin\\gjc.js`,
    `node /usr/lib/node_modules/${PACKAGE}`,
    // The `gajae-code` package on npm and pnpm, whose bin has its own path.
    `bun C:\\Users\\dev\\AppData\\Roaming\\npm\\node_modules\\gajae-code\\bin\\gjc.js`,
    'bun /home/dev/.local/share/pnpm/global/5/node_modules/gajae-code/bin/gjc.js',
    'bun /home/dev/.bun/bin/gjc',
    // A Windows user name with a space puts one in the default npm prefix; the shim quotes it.
    `"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\First Last\\AppData\\Roaming\\npm\\node_modules\\gajae-code\\bin\\gjc.js"`,
    `"C:\\Program Files\\bun\\bun.exe" "C:\\Users\\First Last\\AppData\\Roaming\\npm\\node_modules\\gajae-code\\bin\\gjc.js"`
  ])('recognizes %s', (commandLine) => {
    expect(recognizeAgentProcessFromCommandLine(commandLine)?.agent).toBe('gajae-code')
  })

  it('leaves its ACP server and unrelated bun scripts alone', () => {
    expect(
      recognizeAgentProcessFromCommandLine(`bun /usr/lib/node_modules/${PACKAGE} --mode=acp`)
    ).toBeNull()
    expect(
      recognizeAgentProcessFromCommandLine('bun /usr/lib/node_modules/gajae-code/bin/gjc.js -p hi')
    ).toBeNull()
    expect(recognizeAgentProcessFromCommandLine('bun /home/dev/app/bin/gjc.js')).toBeNull()
  })

  it('accepts bun as the process an installed GJC shows as', () => {
    expect(isAgentForegroundWrapperProcess('bun')).toBe(true)
    expect(isAgentForegroundWrapperProcess('bun.exe', 'gajae-code')).toBe(true)
  })

  it('changes nothing for other agents run by bun', () => {
    for (const commandLine of [
      'bun /usr/lib/node_modules/@openai/codex/bin/codex.js',
      'bun /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js',
      'bun /home/dev/.bun/bin/omp',
      'bun /home/dev/.bun/bin/codex'
    ]) {
      expect(recognizeAgentProcessFromCommandLine(commandLine), commandLine).toBeNull()
    }
    expect(isAgentForegroundWrapperProcess('bun', 'codex')).toBe(false)
    expect(isAgentForegroundWrapperProcess('node', 'codex')).toBe(true)
  })
})
