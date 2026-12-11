import { stripAnsiEscapeSequences } from '../protocol/escape/ansi-escape-sequences'

const COMMAND_STARTED = '\x1b]133;C'
const COMMAND_FINISHED = '\x1b]133;D'
const DEFAULT_MAX_CHARS = 16_000
// Colors and redraws inflate raw output well past the text shown, so keep more raw bytes than that.
const RAW_PER_SHOWN_CHAR = 4

export type CapturedCommandOutput = {
  output: string
  exitCode: number | null
  /** The output kept only its tail. */
  truncated: boolean
}

/** Where the OSC sequence whose body starts at `from` ends (past BEL or ST), or -1 while it is still arriving. */
function oscEnd(text: string, from: number): number {
  for (let index = from; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code === 0x07) {
      return index + 1
    }
    if (code === 0x1b) {
      if (index + 1 === text.length) {
        return -1
      }
      // An ESC other than ST cancels the sequence, as a VT parser does.
      return text[index + 1] === '\\' ? index + 2 : index
    }
  }
  return -1
}

/** Where the tail of `text` could begin `marker`, so that tail waits for the next chunk. */
function partialMarkerStart(text: string, marker: string): number {
  for (let length = Math.min(marker.length - 1, text.length); length > 0; length -= 1) {
    if (marker.startsWith(text.slice(text.length - length))) {
      return text.length - length
    }
  }
  return text.length
}

function readableOutput(raw: string): string {
  return (
    stripAnsiEscapeSequences(raw)
      .replace(/\r+\n/g, '\n')
      .split('\n')
      // A carriage return redraws its line: keep the last frame, as the terminal shows it.
      .map((line) => line.slice(line.lastIndexOf('\r') + 1))
      .join('\n')
      .replace(/^\n+/, '')
      .trimEnd()
  )
}

/** What one shell command printed, read from raw PTY output between its OSC 133;C and 133;D marks. */
export function createOsc133CommandOutputCapture({
  maxChars = DEFAULT_MAX_CHARS
}: { maxChars?: number } = {}): {
  /** Feed one raw PTY chunk; returns the result once, when the first command started here ends. */
  push: (data: string) => CapturedCommandOutput | null
} {
  const maxRaw = maxChars * RAW_PER_SHOWN_CHAR
  let phase: 'waiting' | 'running' | 'done' = 'waiting'
  let carry = ''
  let raw = ''
  let truncated = false

  const append = (chunk: string): void => {
    raw += chunk
    if (raw.length > maxRaw) {
      raw = raw.slice(raw.length - maxRaw)
      truncated = true
    }
  }

  return {
    push(data) {
      if (phase === 'done') {
        return null
      }
      let text = carry + data
      carry = ''
      if (phase === 'waiting') {
        const start = text.indexOf(COMMAND_STARTED)
        if (start === -1) {
          carry = text.slice(partialMarkerStart(text, COMMAND_STARTED))
          return null
        }
        const end = oscEnd(text, start + COMMAND_STARTED.length)
        if (end === -1) {
          carry = text.slice(start)
          return null
        }
        phase = 'running'
        text = text.slice(end)
      }
      const finish = text.indexOf(COMMAND_FINISHED)
      if (finish === -1) {
        const keep = partialMarkerStart(text, COMMAND_FINISHED)
        append(text.slice(0, keep))
        carry = text.slice(keep)
        return null
      }
      append(text.slice(0, finish))
      const end = oscEnd(text, finish + COMMAND_FINISHED.length)
      if (end === -1) {
        carry = text.slice(finish)
        return null
      }
      phase = 'done'
      const exitCode = /^;(-?\d+)/.exec(text.slice(finish + COMMAND_FINISHED.length, end))?.[1]
      let output = readableOutput(raw)
      if (output.length > maxChars) {
        output = output.slice(output.length - maxChars)
        truncated = true
      }
      return { output, exitCode: exitCode === undefined ? null : Number(exitCode), truncated }
    }
  }
}
