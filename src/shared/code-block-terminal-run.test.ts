import { execFileSync } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import { TYPED_STARTUP_LINE_PROMPT_BUDGET_BYTES } from './shell/launch/startup-command-submission'
import {
  CODE_BLOCK_RUN_SCRIPT_ENV,
  codeBlockRunCommand,
  codeBlockRunOutput,
  runCodeBlockScript,
  type CodeBlockRunCall,
  type CodeBlockRunState
} from './code-block-terminal-run'

const MARK = '__orca_run_test'

describe('codeBlockRunOutput', () => {
  it('keeps only the lines between this run’s marks and reads the exit status', () => {
    const lines = [
      `user@host ~ $ 'sh' '-c' '...' '${MARK}' 'bash'`,
      '',
      `${MARK}_start`,
      'Tue Nov 24 18:00:00 UTC 2026',
      '__orca_run_other_done_0',
      '',
      `${MARK}_done_3  `,
      'user@host ~ $'
    ]
    expect(codeBlockRunOutput(lines, MARK)).toEqual({
      output: 'Tue Nov 24 18:00:00 UTC 2026\n__orca_run_other_done_0',
      exitCode: 3,
      started: true
    })
    expect(codeBlockRunOutput([`${MARK}_start`, 'building'], MARK)).toEqual({
      output: 'building',
      exitCode: null,
      started: true
    })
    // Output that pushed the start mark out of the first read still ends at the done mark.
    expect(codeBlockRunOutput(['line 999', 'line 1000', '', `${MARK}_done_0`], MARK)).toEqual({
      output: 'line 999\nline 1000',
      exitCode: 0,
      started: true
    })
  })
})

describe('runCodeBlockScript', () => {
  it('reports the output of a run whose start mark scrolled out before the first read', async () => {
    vi.useFakeTimers()
    try {
      const mark = `__orca_run_${'a'.repeat(32)}`
      const replies: Record<string, unknown> = {
        'terminal.runCodeBlock': { terminal: { handle: 'term-1' }, mark },
        // The host saw the start mark in the stream; the read window holds neither mark.
        'terminal.codeBlockRunStarted': { started: true },
        'terminal.read': {
          terminal: {
            tail: ['line 999', 'line 1000'],
            status: 'running',
            truncated: true,
            limited: true
          }
        }
      }
      // A JSON round trip stands in for the RPC boundary, which hands back untyped replies.
      const call: CodeBlockRunCall = async (method) =>
        JSON.parse(JSON.stringify(replies[method] ?? null))
      const states: CodeBlockRunState[] = []
      const run = runCodeBlockScript({
        call,
        worktreeId: 'wt',
        block: { script: 'yes | head -5000; sleep 600', shell: 'bash' },
        onUpdate: (state) => states.push(state)
      })
      await vi.advanceTimersByTimeAsync(61 * 60_000)
      await run
      expect(states.at(-1)).toEqual({
        status: 'failed',
        output: 'line 999\nline 1000',
        reason: 'timeout'
      })
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('runCodeBlockScript when a read fails', () => {
  // A transient read failure must not abandon and close a run that is still going.
  it('keeps polling a running block past a failed output read', async () => {
    vi.useFakeTimers()
    try {
      const mark = `__orca_run_${'c'.repeat(32)}`
      let reads = 0
      const call: CodeBlockRunCall = async (method) => {
        if (method === 'terminal.read' && ++reads === 1) {
          throw new Error('timeout')
        }
        return JSON.parse(
          JSON.stringify(
            method === 'terminal.runCodeBlock'
              ? { terminal: { handle: 'term-1' }, mark }
              : method === 'terminal.codeBlockRunStarted'
                ? { started: true }
                : { terminal: { tail: [`${mark}_start`, 'ok', '', `${mark}_done_0`] } }
          )
        )
      }
      const states: CodeBlockRunState[] = []
      const run = runCodeBlockScript({
        call,
        worktreeId: 'wt',
        block: { script: 'echo ok', shell: 'bash' },
        onUpdate: (state) => states.push(state)
      })
      await vi.advanceTimersByTimeAsync(2000)
      await run
      expect(states.at(-1)).toEqual({ status: 'done', output: 'ok', exitCode: 0 })
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('runCodeBlockScript before the block starts', () => {
  // Startup output overflowed the host's buffer: a truncated read is no proof the wrapper started.
  it('offers no Stop, reply or terminal until the start mark shows, past long startup output', async () => {
    vi.useFakeTimers()
    try {
      const mark = `__orca_run_${'b'.repeat(32)}`
      let tail = ['user@host ~ $']
      const call: CodeBlockRunCall = async (method) =>
        JSON.parse(
          JSON.stringify(
            method === 'terminal.runCodeBlock'
              ? { terminal: { handle: 'term-1', ptyId: 'pty-1' }, mark }
              : method === 'terminal.codeBlockRunStarted'
                ? { started: false }
                : { terminal: { tail, status: 'running', truncated: true, limited: true } }
          )
        )
      const states: CodeBlockRunState[] = []
      const run = runCodeBlockScript({
        call,
        worktreeId: 'wt',
        block: { script: 'sleep 600', shell: 'bash' },
        onUpdate: (state) => states.push(state)
      })
      await vi.advanceTimersByTimeAsync(2000)
      expect(states.some((state) => 'input' in state || 'terminal' in state)).toBe(false)
      tail = [...tail, `${mark}_start`]
      await vi.advanceTimersByTimeAsync(600)
      const last = states.at(-1)
      expect(last?.status === 'running' && last.input && last.terminal).toBeTruthy()
      tail = [...tail, '', `${mark}_done_0`]
      await vi.advanceTimersByTimeAsync(600)
      await run
    } finally {
      vi.useRealTimers()
    }
  })
})

// The run's shell gets the block as the host passes it, in the environment.
function runInSh(command: string, script: string): string[] {
  const env = { ...process.env, [CODE_BLOCK_RUN_SCRIPT_ENV]: script }
  return execFileSync('sh', ['-c', command], { encoding: 'utf8', env }).split('\n')
}

describe.skipIf(process.platform === 'win32')('codeBlockRunCommand', () => {
  it('types a line inside the canonical-mode budget however long the block is', () => {
    const script = Array.from({ length: 200 }, (_, i) => `echo line ${i}`).join('\n')
    const command = codeBlockRunCommand({ script, shell: 'sh' }, MARK)
    expect(new TextEncoder().encode(command).byteLength).toBeLessThanOrEqual(
      TYPED_STARTUP_LINE_PROMPT_BUDGET_BYTES
    )
    const { output, exitCode } = codeBlockRunOutput(runInSh(command, script), MARK)
    expect(exitCode).toBe(0)
    expect(output.split('\n').at(-1)).toBe('line 199')
  })

  it('runs the block as written and reports its exit, even when it calls exit', () => {
    const script = "printf '%s\\n' \"a\\\\b c'd\"\nprintf 'x\\ty\\n' | od -c | head -1\nexit 3"
    const command = codeBlockRunCommand({ script, shell: 'sh' }, MARK)
    expect(command).not.toMatch(/[\t\n]/)
    const { output, exitCode } = codeBlockRunOutput(runInSh(`${command}; true`, script), MARK)
    expect(exitCode).toBe(3)
    expect(output.split('\n')[0]).toBe("a\\b c'd")
    expect(output).toContain('x  \\t   y')
  })

  it('keeps literal tabs in quoted strings and heredocs', () => {
    const script = "printf '%s\\n' 'a\tb'\ncat <<'EOF'\n\tindented\nEOF"
    const command = codeBlockRunCommand({ script, shell: 'sh' }, MARK)
    expect(command).not.toMatch(/[\t\n]/)
    expect(codeBlockRunOutput(runInSh(command, script), MARK).output).toBe('a\tb\n\tindented')
  })
})
