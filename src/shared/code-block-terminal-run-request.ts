/** The host's side of a code block's Play: the same rules the chat offers Play by, checked where it runs. */
import type { AgentStartupShell } from './agent-launch/startup/tui-agent-startup-shell'
import { codeBlockTerminalScript, type CodeBlockScript } from './code-block-terminal-script'
import { codeBlockRunCommand } from './code-block-terminal-run'

/** What a client asks the host to run: a block's script exactly as `codeBlockTerminalScript` gave it. */
export type CodeBlockRunRequest = CodeBlockScript

/** The line the host types into the run's terminal; throws for a block the chat would not offer Play on. */
export function codeBlockRunHostCommand(
  request: CodeBlockRunRequest,
  hostShell: AgentStartupShell,
  mark: string
): string {
  // The typed line is POSIX-quoted `sh`, which PowerShell and cmd can't run.
  if (hostShell !== 'posix') {
    throw new Error('code_block_run_shell_unsupported')
  }
  const block = codeBlockTerminalScript(request.script, request.shell)
  if (!block || block.script !== request.script || block.shell !== request.shell) {
    throw new Error('code_block_run_refused')
  }
  return codeBlockRunCommand(block, mark)
}
