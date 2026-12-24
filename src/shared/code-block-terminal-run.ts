/** Runs a chat code block in a background terminal and reads its output back for the chat to show under it. */
import type { RuntimeTerminalRead } from './terminal/runtime/runtime-terminal-contracts'
import type { CodeBlockScript } from './code-block-terminal-script'
import type { RpcMethodName } from './rpc-contract/rpc-params-catalog.generated'
import { errorMessage } from './errors/error-message'

export type CodeBlockRunCall = <T>(method: RpcMethodName, params: unknown) => Promise<T>

export type CodeBlockRunState =
  | {
      status: 'running'
      output: string
      input?: CodeBlockRunInput
      /** The run's own PTY, which Interact opens so the user can type into it. */
      terminal?: CodeBlockRunTerminal
      /** Quiet at a prompt; never answered for the user. */
      waiting?: boolean
    }
  | { status: 'done'; output: string; exitCode: number }
  | { status: 'failed'; output: string; reason: 'closed' | 'timeout' | 'error'; message?: string }

/** Answers a running block's prompts: a line typed back to it, or Ctrl+C. */
export type CodeBlockRunInput = {
  send: (line: string) => Promise<void>
  interrupt: () => Promise<void>
}

/** The run's PTY; `ptyId` is the host's own id, which hosts before it didn't send. */
export type CodeBlockRunTerminal = { handle: string; ptyId: string | null }

/** What a chat hands its code blocks: run `block`, reporting each new read of its output. */
export type CodeBlockScriptRunner = (
  block: CodeBlockScript,
  onUpdate: (state: CodeBlockRunState) => void
) => Promise<void>

const POLL_MS = 500
// Counted from the last output, unless the run waits for input; then only the hard cap ends it.
const QUIET_TIMEOUT_MS = 5 * 60_000
export const CODE_BLOCK_RUN_HARD_TIMEOUT_MS = 60 * 60_000
const QUIET_WAITING_MS = 5000
// Reads in a row that may fail before the run counts as lost: one failed read proves nothing about the run.
const READ_FAILURES_MAX = 10
const PROMPT_QUIET_MS = 1500
// `? Pick one`, `Password:`, `Continue?`, `[y/N]`, `(yes/no)`: what interactive CLIs end on while they wait.
const PROMPT_LINE = /(?:^\s*\?\s.*|[?:]|\[(?:y\/n|yes\/no)\]|\((?:y\/n|yes\/no)\))$/i

/** A live run waits for input once its output stopped at a prompt-like line for 1.5 s, or stopped
 *  for 5 s; a run that printed nothing yet (a shell still starting, a `sleep`) never waits. */
export function codeBlockRunWaiting(output: string, quietMs: number): boolean {
  const last = output.trimEnd().split('\n').at(-1) ?? ''
  if (!last) {
    return false
  }
  return quietMs >= QUIET_WAITING_MS || (quietMs >= PROMPT_QUIET_MS && PROMPT_LINE.test(last))
}

export const CODE_BLOCK_RUN_TOO_LONG = 'code_block_run_too_long'
/** The block reaches the run's shell in this variable, so the typed line stays one short fixed line. */
export const CODE_BLOCK_RUN_SCRIPT_ENV = 'ORCA_CODE_BLOCK_SCRIPT'
// Well inside one Windows environment value (32,767 UTF-16 units) and Linux's 128 KiB per string.
const CODE_BLOCK_RUN_SCRIPT_MAX_BYTES = 24_000

/** A block whose script would not fit its environment variable. */
export function codeBlockRunTooLong(block: CodeBlockScript): boolean {
  return new TextEncoder().encode(block.script).byteLength > CODE_BLOCK_RUN_SCRIPT_MAX_BYTES
}

// Runs the block in its own shell, so an `exit` in it still lets the wrapper print the status.
// The INT trap keeps the wrapper alive through Stop's Ctrl+C and records it, so a Stop that lands
// after the start mark but before the launch skips the block; the block gets the default handler back.
// The screen and scrollback clear first and the start mark prints concealed, so the run's terminal
// shows the block's output, not the typed wrapper.
// Done, the wrapper holds the terminal until it closes, so nothing typed late reaches the parent shell.
const WRAPPER = `i=; trap i=1 INT; printf "\\033[3J\\033[H\\033[2J\\033[8m%s_start\\033[0m\\n" "$1"; s=$${CODE_BLOCK_RUN_SCRIPT_ENV}; unset ${CODE_BLOCK_RUN_SCRIPT_ENV}; r=130; [ -n "$i" ] || { "$2" -c "$s"; r=$?; }; printf "\\n%s_done_%s\\n" "$1" "$r"; [ -t 0 ] || exit 0; trap "" INT QUIT TSTP; while :; do sleep 3600; done`

// oxlint-disable-next-line no-control-regex -- Why: raw output carries the wrapper's own screen escapes.
const CSI = /\x1b\[[0-9;?]*[A-Za-z]/g

// Quoted alike by sh, bash, zsh and fish: nothing but plain text sits inside the single quotes.
function quoteForAnyShell(text: string): string {
  return `'${text.replace(/[\\']/g, (c) => (c === '\\' ? "'\\\\'" : "'\\''"))}'`
}

/** One typed line in any of those shells, the same length for every block: the script comes from
 *  `CODE_BLOCK_RUN_SCRIPT_ENV`, so no canonical-mode line limit can cut it. */
export function codeBlockRunCommand(block: CodeBlockScript, mark: string): string {
  return ['sh', '-c', WRAPPER, 'sh', mark, block.shell].map(quoteForAnyShell).join(' ')
}

/** The lines between this run's start and done marks; exitCode once the done mark printed.
 *  `started`: the host or an earlier read saw the start mark, so a tail without it has scrolled past it. */
export function codeBlockRunOutput(
  lines: readonly string[],
  mark: string,
  started = false
): { output: string; exitCode: number | null; started: boolean } {
  const trimmed = lines.map((line) => line.replace(CSI, '').trimEnd())
  const startAt = trimmed.lastIndexOf(`${mark}_start`)
  const donePattern = new RegExp(`^${mark}_done_(\\d+)$`)
  // A done mark proves the run started even when its output pushed the start mark out of the read.
  if (startAt === -1 && !started && !trimmed.some((line) => donePattern.test(line))) {
    return { output: '', exitCode: null, started }
  }
  const doneAt = trimmed.findIndex((line, index) => index > startAt && donePattern.test(line))
  const shown = trimmed.slice(startAt + 1, doneAt === -1 ? undefined : doneAt)
  const match = doneAt === -1 ? null : donePattern.exec(trimmed[doneAt] ?? '')
  return {
    // Only the wrapper's own blank line before the done mark goes; the output keeps its indentation.
    output: (shown.at(-1) === '' ? shown.slice(0, -1) : shown).join('\n'),
    exitCode: match ? Number(match[1]) : null,
    started: true
  }
}

type SentInput = {
  send?: { accepted?: boolean; bytesWritten?: number; writeSettlement?: { outcome?: string } }
}

export const CODE_BLOCK_RUN_INPUT_MAYBE_SENT = 'code_block_run_input_maybe_sent'

// A send the host answered without taking (input paused, guard refused) did not reach the run,
// unless some of it went out first: then the reply may already be in the command.
function assertAccepted(reply: SentInput): void {
  const send = reply.send
  if (send?.accepted === false) {
    throw new Error(
      send.writeSettlement?.outcome === 'unverifiable' || (send.bytesWritten ?? 0) > 0
        ? CODE_BLOCK_RUN_INPUT_MAYBE_SENT
        : 'code_block_run_input_refused'
    )
  }
}

type CreatedRun = { terminal: { handle: string; ptyId?: string | null }; mark: string }
type TerminalRead = {
  terminal: Pick<RuntimeTerminalRead, 'tail' | 'status' | 'limited'>
}

export async function runCodeBlockScript(args: {
  call: CodeBlockRunCall
  worktreeId: string
  block: CodeBlockScript
  onUpdate: (state: CodeBlockRunState) => void
}): Promise<void> {
  const { call, worktreeId, block, onUpdate } = args
  let output = ''
  let started = false
  let handle: string | null = null
  try {
    if (codeBlockRunTooLong(block)) {
      throw new Error(CODE_BLOCK_RUN_TOO_LONG)
    }
    onUpdate({ status: 'running', output })
    // The host re-checks the block and its shell, picks the run's mark and types the line itself.
    const created = await call<CreatedRun>('terminal.runCodeBlock', {
      worktree: `id:${worktreeId}`,
      script: block.script,
      shell: block.shell
    })
    const { mark } = created
    // The mark goes into a pattern below, so only the shape the host makes is read.
    if (!/^__orca_run_[0-9a-f]{32}$/.test(mark)) {
      throw new Error('code_block_run_bad_mark')
    }
    const terminal = created.terminal.handle
    handle = terminal
    const runTerminal: CodeBlockRunTerminal = {
      handle: terminal,
      ptyId: created.terminal.ptyId ?? null
    }
    const input: CodeBlockRunInput = {
      // The host refuses a reply once the block finished, so the caller keeps the line.
      // A failed call may have lost the answer after the host wrote the line, so it may have arrived.
      send: async (line) => {
        const reply = await call<SentInput>('terminal.send', {
          terminal,
          text: line,
          enter: true,
          requireWriteSettlement: true
        }).catch(() => {
          throw new Error(CODE_BLOCK_RUN_INPUT_MAYBE_SENT)
        })
        assertAccepted(reply)
      },
      interrupt: async () => {
        assertAccepted(await call<SentInput>('terminal.send', { terminal, interrupt: true }))
      }
    }
    const startedAt = Date.now()
    let changedAt = startedAt
    let waiting = false
    let readFailures = 0
    while (
      Date.now() - startedAt < CODE_BLOCK_RUN_HARD_TIMEOUT_MS &&
      (waiting || Date.now() - changedAt < QUIET_TIMEOUT_MS)
    ) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS))
      // The host scans the run's output stream for its marks, which a read loses past its buffer.
      // A failed answer proves nothing, so the next poll asks again; the marks in the reads below still count.
      const host = await call<{ started?: boolean; exitCode?: number }>(
        'terminal.codeBlockRunStarted',
        { terminal: handle, mark }
      ).catch(() => ({ started: false, exitCode: undefined }))
      started ||= host.started === true
      const hostExitCode = typeof host.exitCode === 'number' ? host.exitCode : null
      // Read after the host's answer, so a finished run's output is all there. A finished run's
      // terminal may close before this read; its exit still stands, with the output read so far.
      // Unfinished, a failed read is asked again like the status: only a run of failures ends it.
      let read: TerminalRead
      try {
        read = await call<TerminalRead>('terminal.read', { terminal: handle, limit: 1000 })
        readFailures = 0
      } catch (error) {
        if (hostExitCode !== null) {
          onUpdate({ status: 'done', output, exitCode: hostExitCode })
          return
        }
        if (++readFailures >= READ_FAILURES_MAX) {
          throw error
        }
        continue
      }
      const result = codeBlockRunOutput(read.terminal.tail, mark, started)
      if (result.output !== output) {
        changedAt = Date.now()
      }
      output = result.output
      started = result.started
      const exitCode = hostExitCode ?? result.exitCode
      if (exitCode !== null) {
        onUpdate({ status: 'done', output, exitCode })
        return
      }
      if (read.terminal.status === 'exited') {
        onUpdate({ status: 'failed', output, reason: 'closed' })
        return
      }
      waiting = codeBlockRunWaiting(output, Date.now() - changedAt)
      // Until the start mark shows, the line may still be queued: Ctrl+C or a reply would hit the
      // shell, and the block could run after Stop. So Stop, replies and Interact wait for it.
      onUpdate(
        started
          ? { status: 'running', output, input, terminal: runTerminal, waiting }
          : { status: 'running', output, waiting }
      )
    }
    onUpdate({ status: 'failed', output, reason: 'timeout' })
  } catch (error) {
    onUpdate({
      status: 'failed',
      output,
      reason: 'error',
      message: errorMessage(error)
    })
  } finally {
    if (handle) {
      void call('terminal.close', { terminal: handle }).catch(() => {})
    }
  }
}
