import { hasControlByte } from '../../shell/launch/startup-command-submission'
import { stripHiddenPromptCharacters } from '../../text/prompt-hidden-characters'
import type { CapturedCommandOutput } from '../../terminal/output/terminal-osc133-command-output-capture'

// A `console` block mixes prompts with output, and an unlabeled one may be prose or output.
const RUNNABLE_SHELL_LANGUAGES = new Set(['bash', 'sh', 'shell', 'zsh'])

/** The command a chat's shell code block runs, or null when it must not be offered: what runs is
 *  exactly what the reader sees. */
export function runnableShellBlockCommand(
  language: string | undefined,
  code: string
): string | null {
  if (!language || !RUNNABLE_SHELL_LANGUAGES.has(language.trim().toLowerCase())) {
    return null
  }
  const command = code.replace(/\r\n/g, '\n').replace(/\n+$/, '')
  if (!command.trim() || stripHiddenPromptCharacters(command).removed !== null) {
    return null
  }
  // Tabs and line breaks are the only control bytes a reader sees as written.
  return command.split('\n').some((line) => hasControlByte(line.replaceAll('\t', '')))
    ? null
    : command
}

/** A finished run as chat text: the command and its output in a fence one backtick longer than any
 *  run of backticks inside, so the output cannot close it. */
export function formatShellRunForChat(command: string, result: CapturedCommandOutput): string {
  const body = result.output ? `$ ${command}\n${result.output}` : `$ ${command}`
  const longestRun = Math.max(0, ...(body.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(Math.max(3, longestRun + 1))
  const truncated = result.truncated ? ' (output truncated to its last lines)' : ''
  return `${fence}console\n${body}\n${fence}\nExit code: ${result.exitCode ?? 'unknown'}${truncated}`
}
