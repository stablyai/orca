// The words a command's row says on every screen: what the agent said it was for, else what it runs.
import { ellipsizeCodeUnits, sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import { LEADING_CD, PLAIN_ASSIGNMENT_LINE } from './native-chat-tidy-command'
import {
  nativeChatCommandDescription,
  nativeChatFullCommand,
  nativeChatPlainCommandInput
} from './native-chat-tool-input-text'
import { MAX_TOOL_PREVIEW_LENGTH, unwrapPowerShellCommand } from './native-chat-tool-preview-prefix'

/** More than the widest row shows; the row itself cuts the rest at its end. */
const MAX_ROW_TEXT_LENGTH = 400
/** Enough to pass a long `cd` without reading a script's whole body. */
const MAX_TIDIED_LENGTH = 4000
// Joins lines continued with a backslash; a path's own trailing backslash has no space before it.
const LINE_CONTINUATION = /[ \t]\\\r?\n[ \t]*/g

export type NativeChatCommandRow = {
  text: string
  /** `text` is the agent's description, not the command. */
  described: boolean
  /** The whole command. */
  command: string
  /** The command as written, for the row to open to; null when the row's words are the whole of a short one. */
  detail: string | null
}

function rowText(text: string): string {
  return ellipsizeCodeUnits(text.replace(/\s+/g, ' ').trim(), MAX_ROW_TEXT_LENGTH)
}

// A comment, or `set` with nothing but plain options, on its way to the real command.
const SETUP_LINE =
  /^(?:#.*(?:\r?\n|$)|set(?:[ \t]+[-+]\w+(?:[ \t]+[a-z]+)?)+[ \t\r]*(?:&&|;|\n)|\\\r?\n)\s*/
// Code a path can run: a substitution, a redirect, or a bare parenthesis (PowerShell, zsh).
const RUNS_CODE = /[`<>]|\$\(|^(?:[^"']|"[^"]*"|'[^']*')*\(/

/** A script cut to its first real line: plain `cd`s, comments and `set` lines go, and "…" stands for later lines. */
function firstRealLine(script: string): string {
  const whole = script.trim()
  let text = whole
  for (;;) {
    const cd = LEADING_CD.exec(text)?.[0]
    const skipped =
      cd && !RUNS_CODE.test(cd)
        ? cd
        : (SETUP_LINE.exec(text) ?? PLAIN_ASSIGNMENT_LINE.exec(text))?.[0]
    if (!skipped) {
      break
    }
    text = text.slice(skipped.length)
  }
  const [line, ...later] = (text || whole).replace(LINE_CONTINUATION, ' ').split('\n')
  return later.length > 0 ? `${line!.trim()} …` : line!
}

/** Null when the input names no command. */
export function nativeChatCommandRow(name: string, input: unknown): NativeChatCommandRow | null {
  const command = nativeChatFullCommand(input)
  if (command === null) {
    return null
  }
  const written = nativeChatPlainCommandInput(input)
  const detail = written?.trim() === command ? written : command
  const description = nativeChatCommandDescription(input)
  if (description !== null) {
    return { text: rowText(description), described: true, command, detail }
  }
  const script = name === 'shell' ? unwrapPowerShellCommand(command) : command
  const text = rowText(firstRealLine(sliceAtCodeUnitLimit(script, MAX_TIDIED_LENGTH)))
  return {
    text,
    described: false,
    command,
    detail: text === command && text.length <= MAX_TOOL_PREVIEW_LENGTH ? null : detail
  }
}
