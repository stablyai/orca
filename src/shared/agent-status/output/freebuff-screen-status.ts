import type { ParsedAgentStatusPayload } from '../contracts/agent-status-types'
import { extractLastOscTitle } from '../title/osc-title-extraction'
import { extractOscTitleScanTail } from '../title/osc-title-scan-tail'
import { advancePartialEscapeTail } from '../../terminal/protocol/escape/terminal-partial-escape-tail'

const FREEBUFF_SYNC_FRAME_END = '\x1b[?2026l'
const FREEBUFF_SYNC_FRAME_END_SEAM_CHARS = FREEBUFF_SYNC_FRAME_END.length - 1

export function splitFreebuffScreenUpdates(data: string, pendingEscape: string): string[] {
  if (data.length === 0) {
    return []
  }
  if (
    !data.includes(FREEBUFF_SYNC_FRAME_END) &&
    (pendingEscape.length === 0 ||
      !(
        (pendingEscape.length <= FREEBUFF_SYNC_FRAME_END_SEAM_CHARS
          ? pendingEscape
          : pendingEscape.slice(-FREEBUFF_SYNC_FRAME_END_SEAM_CHARS)) +
        data.slice(0, FREEBUFF_SYNC_FRAME_END_SEAM_CHARS)
      ).includes(FREEBUFF_SYNC_FRAME_END))
  ) {
    return [data]
  }
  const input = pendingEscape + data
  const chunks: string[] = []
  let start = 0
  // oxlint-disable-next-line no-control-regex -- Terminal protocol delimiters contain ESC and BEL.
  for (const match of input.matchAll(/\x1b\[\?2026l/g)) {
    const end = match.index + match[0].length - pendingEscape.length
    if (end > start) {
      chunks.push(data.slice(start, end))
    }
    start = Math.max(start, end)
  }
  if (start < data.length) {
    chunks.push(data.slice(start))
  }
  return chunks
}

function cleanBoxLine(line: string): string {
  return line.replace(/^[\u2502\u2503\s]+|[\u2502\u2503\s]+$/g, '').trim()
}

type FreebuffScreenStatus = Omit<ParsedAgentStatusPayload, 'prompt' | 'agentType'>

/** The question box Freebuff draws above its footer while it waits for an answer. */
function readQuestionDialog(lines: readonly string[], footer: number): FreebuffScreenStatus | null {
  const dialog = lines.findLastIndex((line) =>
    /[\u256D\u2500].*Some questions for you.*[\u2500\u256E]/.test(line)
  )
  if (
    dialog === -1 ||
    dialog >= footer ||
    !/\u2191\u2193 navigate/.test(lines.slice(dialog, footer).join('\n'))
  ) {
    return null
  }
  const body = lines.slice(dialog + 1, footer).map(cleanBoxLine)
  const question = body
    .find((line) => /^[\u25BC\u25B6\u25B8\u25BE\u25BA]/.test(line))
    ?.replace(/^[\u25BC\u25B6\u25B8\u25BE\u25BA]\s*/, '')
  const options = body.flatMap((line) => {
    const match = /^[\u25CB\u25CF]\s+(.+)$/.exec(line)
    return match ? [{ label: match[1], description: '' }] : []
  })
  return {
    state: 'waiting',
    toolName: 'ask_user',
    toolInput: question ?? 'Freebuff is waiting for an answer',
    ...(question
      ? { interactivePrompt: JSON.stringify({ questions: [{ question, options }] }) }
      : {})
  }
}

/** Reads the live composer area, never status words in the conversation above it. */
export function readFreebuffScreenStatus(
  lines: readonly string[],
  alternate: boolean
): FreebuffScreenStatus | null {
  const text = lines.join('\n')
  if (!alternate) {
    if (
      /freebuff found agent files in this repository/.test(text) &&
      /Load and run these\? \[y\/N\]/.test(text)
    ) {
      return { state: 'blocked', toolInput: 'Trust repository agent files? [y/N]' }
    }
    return null
  }
  if (/Press ENTER to login\.\.\./.test(text)) {
    return { state: 'blocked', toolInput: 'Sign in to Freebuff' }
  }
  const footer = lines.findLastIndex((line) => /\/model\s+to change.*Chat:/.test(line))
  if (footer === -1) {
    return null
  }
  const question = readQuestionDialog(lines, footer)
  if (question) {
    return question
  }
  const composerTop = lines.findLastIndex(
    (line, index) => index < footer && /^\s*\u256D\u2500+\u256E\s*$/.test(line)
  )
  if (composerTop === -1 || footer - composerTop > 12) {
    return null
  }
  const status = lines[composerTop - 1]?.trim() ?? ''
  if (
    /^(?:thinking|working|connecting|retrying)\.\.\./.test(status) ||
    status.startsWith('high demand — in line')
  ) {
    return { state: 'working' }
  }
  if (status === '' && text.includes('Your first message starts the session.')) {
    return { state: 'done', sessionBoundary: true }
  }
  // Freebuff ends the bar with this control only while idle; a narrow pane lifts it to its own row.
  const idleControl = '\u2715 End session'
  if (status.endsWith(idleControl) || lines[composerTop - 2]?.trim() === idleControl) {
    return { state: 'done' }
  }
  return null
}

type FreebuffScreenObserveOptions = {
  /** Pre-extracted last OSC title for this chunk (`null` = scanned and none found); skips internal title scan. */
  preScannedOscTitle?: string | null
  /** Pre-computed synchronized-output and partial-escape state from the emulator; skips internal frame scan. */
  screenState?: {
    insideFrame: boolean
    hasPartialEscapeTail: boolean
  }
}

function sameFreebuffPayload(a: ParsedAgentStatusPayload, b: ParsedAgentStatusPayload): boolean {
  return (
    a.state === b.state &&
    a.agentType === b.agentType &&
    a.prompt === b.prompt &&
    a.sessionBoundary === b.sessionBoundary &&
    a.toolName === b.toolName &&
    a.toolInput === b.toolInput &&
    a.interactivePrompt === b.interactivePrompt
  )
}

/** One observation stream per execution-host terminal; recreated with its screen model. */
export class FreebuffScreenStatusTracker {
  private titleTail = ''
  private frameTail = ''
  private insideFrame = false
  private identified: boolean
  private prompt = ''
  private previous: ParsedAgentStatusPayload | null = null
  private worked = false

  constructor(identified = false) {
    this.identified = identified
  }

  get isIdentified(): boolean {
    return this.identified
  }

  observe(
    data: string,
    readScreen: () => { lines: readonly string[]; alternate: boolean },
    options?: FreebuffScreenObserveOptions
  ): ParsedAgentStatusPayload | null {
    this.observeTitle(data, options?.preScannedOscTitle)
    if (!this.identified || this.isMidFrame(data, options?.screenState)) {
      return null
    }
    const { lines, alternate } = readScreen()
    const result = readFreebuffScreenStatus(lines, alternate)
    if (!result) {
      return null
    }
    if (result.sessionBoundary) {
      this.prompt = ''
      this.worked = false
    }
    const payload: ParsedAgentStatusPayload = {
      ...result,
      agentType: 'freebuff',
      prompt: this.prompt,
      ...(result.state === 'done' && !this.worked ? { sessionBoundary: true } : {})
    }
    if (result.state === 'working' || result.state === 'waiting') {
      this.worked = true
    }
    if (this.previous !== null && sameFreebuffPayload(this.previous, payload)) {
      return null
    }
    this.previous = { ...payload }
    return payload
  }

  private observeTitle(data: string, preScannedTitle: string | null | undefined): void {
    if (preScannedTitle !== undefined) {
      this.titleTail = ''
      this.adoptTitle(preScannedTitle)
    } else if (this.titleTail.length > 0 || data.includes('\x1b]')) {
      const titleInput = this.titleTail.length === 0 ? data : this.titleTail + data
      this.titleTail = extractOscTitleScanTail(titleInput)
      this.adoptTitle(extractLastOscTitle(titleInput))
    } else if (data.endsWith('\x1b')) {
      this.titleTail = '\x1b'
    }
  }

  private adoptTitle(title: string | null): void {
    if (title?.startsWith('Freebuff: ')) {
      this.identified = true
      this.prompt = title.slice('Freebuff: '.length)
    }
  }

  /** Whether the screen is half drawn: inside a synchronized frame, or cut within an escape. */
  private isMidFrame(
    data: string,
    screenState: FreebuffScreenObserveOptions['screenState']
  ): boolean {
    if (screenState !== undefined) {
      this.frameTail = ''
      this.insideFrame = screenState.insideFrame
      return this.insideFrame || screenState.hasPartialEscapeTail
    }
    if (this.frameTail.length > 0 || data.includes('\x1b[?2026')) {
      const frameInput = this.frameTail.length === 0 ? data : this.frameTail + data
      // oxlint-disable-next-line no-control-regex -- Terminal protocol delimiters contain ESC and BEL.
      for (const match of frameInput.matchAll(/\x1b\[\?2026([hl])/g)) {
        this.insideFrame = match[1] === 'h'
      }
    }
    this.frameTail = advancePartialEscapeTail(this.frameTail, data)
    return this.insideFrame || this.frameTail.length > 0
  }
}
