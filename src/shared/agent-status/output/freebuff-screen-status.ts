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

/** Reads the live composer area, never status words in the conversation above it. */
export function readFreebuffScreenStatus(
  lines: readonly string[],
  alternate: boolean
): Omit<ParsedAgentStatusPayload, 'prompt' | 'agentType'> | null {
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
  const dialog = lines.findLastIndex((line) =>
    /[\u256D\u2500].*Some questions for you.*[\u2500\u256E]/.test(line)
  )
  if (
    dialog !== -1 &&
    dialog < footer &&
    /\u2191\u2193 navigate/.test(lines.slice(dialog, footer).join('\n'))
  ) {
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
  // The bar ends with "✕ End session" only while idle; its label varies by plan
  // (untimed sessions show just the context readout). A narrow terminal wraps
  // that control onto its own row, above a blank separator, so a blank row above
  // the composer looks one row further. Only that single row is tested, never a
  // joined pair: the line above a transient mid-turn notice is assistant output,
  // and a readout on its own is not a done signal.
  const bar = status === '' ? (lines[composerTop - 2]?.trim() ?? '') : status
  if (/End session/.test(bar) && !/(?:■|▌)\s*Esc\b/.test(bar)) {
    return { state: 'done' }
  }
  return null
}

export type FreebuffScreenObserveOptions = {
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
    if (options?.preScannedOscTitle !== undefined) {
      this.titleTail = ''
      if (options.preScannedOscTitle?.startsWith('Freebuff: ')) {
        this.identified = true
        this.prompt = options.preScannedOscTitle.slice('Freebuff: '.length)
      }
    } else if (this.titleTail.length > 0 || data.includes('\x1b]')) {
      const titleInput = this.titleTail.length === 0 ? data : this.titleTail + data
      this.titleTail = extractOscTitleScanTail(titleInput)
      const title = extractLastOscTitle(titleInput)
      if (title?.startsWith('Freebuff: ')) {
        this.identified = true
        this.prompt = title.slice('Freebuff: '.length)
      }
    } else if (data.endsWith('\x1b')) {
      this.titleTail = '\x1b'
    }
    if (!this.identified) {
      return null
    }
    if (options?.screenState !== undefined) {
      this.frameTail = ''
      this.insideFrame = options.screenState.insideFrame
      if (this.insideFrame || options.screenState.hasPartialEscapeTail) {
        return null
      }
    } else {
      if (this.frameTail.length > 0 || data.includes('\x1b[?2026')) {
        const frameInput = this.frameTail.length === 0 ? data : this.frameTail + data
        // oxlint-disable-next-line no-control-regex -- Terminal protocol delimiters contain ESC and BEL.
        for (const match of frameInput.matchAll(/\x1b\[\?2026([hl])/g)) {
          this.insideFrame = match[1] === 'h'
        }
      }
      this.frameTail = advancePartialEscapeTail(this.frameTail, data)
      if (this.insideFrame || this.frameTail.length > 0) {
        return null
      }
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
}
