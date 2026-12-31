import {
  advanceWholeEscapeTail,
  mayBeCappedPartialEscapeTail
} from '../protocol/escape/terminal-partial-escape-tail'
import { CoveredOutputSignals } from './terminal-covered-output-signals'

// More than a viewer queues, and short enough to read at once.
const DEFAULT_MAX_CHARS = 320 * 1024
const BLOCK_CHARS = 32
const MAX_CHARS_READ_AHEAD = 32 * 1024
const SHORT_CHARS = 8 * 1024
// oxlint-disable-next-line no-control-regex -- terminal control characters
const C1 = /[\x80-\x9f]/
const NONE_CHECKED = { blocks: 0, chars: 0 }

/** How far a viewer has the output, or at least its signals. */
export type UnreadOutputReader = { settledSeq: number }

type Block = {
  startSeq: number
  seq: number
  data: string
  startsInEscape: boolean
  /** What came before it is unknown, or not in the block before. */
  followsGap: boolean
  /** Some output before it never came, and no image told what escape that left. */
  isAfterLoss: boolean
  /** Rewritten output has no position for each character. */
  isRewritten: boolean
  /** The viewer dropped it while it still waits for output before it. */
  isSkipped?: boolean
  /** What an early read found; null when that is not worth keeping. */
  read?: { signals: string; scan: CoveredOutputSignals; textTail: string } | null
}

/** The output of one PTY from where its slowest viewer is, for what an image does not show of it. */
export class UnreadTerminalOutput {
  /** The first one starts outside of any escape. */
  private blocks: Block[] = []
  private chars = 0
  private openEscape = ''
  private endSeq = 0
  private isAfterLoss = false
  /** Blocks at the front that `trim` need not look at again: all but the first start in an escape. */
  private checked = NONE_CHECKED
  private numbering: number
  readonly readers = new Set<UnreadOutputReader>()

  /** @param openEscape the unfinished escape that the output up to `seq` ends in */
  constructor(
    openEscape: string,
    seq: number,
    private readonly currentNumbering: () => number,
    private readonly maxChars = DEFAULT_MAX_CHARS
  ) {
    this.numbering = currentNumbering()
    this.endSeq = seq
    this.startIn(openEscape, seq)
  }

  append = (
    data: string,
    meta?: { seq?: number; rawLength?: number; transformed?: boolean },
    escapeTail?: { before: string; after: string }
  ): void => {
    if (typeof meta?.seq !== 'number') {
      return
    }
    const rawLength = meta.rawLength ?? data.length
    const startSeq = meta.seq - rawLength
    this.noteNumbering(startSeq)
    this.trim()
    this.isAfterLoss ||= startSeq !== this.endSeq
    this.blocks.push({
      startSeq,
      seq: meta.seq,
      data,
      startsInEscape: this.openEscape !== '',
      followsGap: startSeq !== this.endSeq,
      isAfterLoss: this.isAfterLoss,
      isRewritten: meta.transformed === true || rawLength !== data.length
    })
    this.endSeq = meta.seq
    this.openEscape =
      escapeTail?.before === this.openEscape
        ? escapeTail.after
        : advanceWholeEscapeTail(this.openEscape, data)
    this.chars += data.length + BLOCK_CHARS
    if (this.chars > this.maxChars) {
      this.trim()
    }
  }

  /** What the output up to `seq` ends in, for a viewer that never got that output. */
  noteEscapeAt(seq: number, openEscape: string): void {
    this.noteNumbering(seq)
    const isSplit = this.splitAfterGap(seq, openEscape)
    this.checked = NONE_CHECKED
    const { blocks } = this
    const next = blocks.findIndex(({ startSeq }) => startSeq >= seq)
    const index = next === -1 ? blocks.length : next
    const isKnown =
      blocks.some((block) => block.seq === seq || (block.startSeq < seq && seq < block.seq)) ||
      (index === blocks.length && (seq < this.endSeq || (seq === this.endSeq && !this.isAfterLoss)))
    if (!isSplit && (isKnown || (blocks[index]?.startSeq ?? seq) > seq)) {
      return
    }
    this.openEscape = openEscape
    this.isAfterLoss = false
    for (const block of blocks.slice(index)) {
      // What a later loss left stays unknown.
      this.isAfterLoss ||= block.isAfterLoss && block.followsGap && block.startSeq > seq
      block.isAfterLoss &&= this.isAfterLoss
      block.read = undefined
      block.startsInEscape = this.openEscape !== ''
      this.openEscape = advanceWholeEscapeTail(this.openEscape, block.data)
    }
    if (openEscape) {
      this.endSeq = Math.max(this.endSeq, seq)
      if (blocks[index]?.startSeq === seq) {
        blocks[index]!.followsGap = false
      }
      blocks.splice(index, 0, escapeBlock(openEscape, seq))
      this.chars += openEscape.length + BLOCK_CHARS
    }
  }

  /** Output behind a gap can start in the middle of an escape, so an image that ends in it knows better. */
  private splitAfterGap(seq: number, openEscape: string): boolean {
    const index = this.blocks.findIndex((block) => block.startSeq < seq && seq <= block.seq)
    const block = this.blocks[index]
    if (!block?.isAfterLoss || block.isRewritten) {
      return false
    }
    const scan = new UnreadOutputScan(this.blocks)
    scan.readTo(seq)
    // Older hosts leave out the string that an escape ends.
    if (scan.openEscape.endsWith(openEscape)) {
      return false
    }
    const at = seq - block.startSeq
    const front = { ...block, read: undefined, seq, data: block.data.slice(0, at) }
    const rest = {
      ...block,
      read: undefined,
      followsGap: false,
      startSeq: seq,
      data: block.data.slice(at)
    }
    this.blocks.splice(index, 1, front, ...(rest.data ? [rest] : []))
    this.chars += BLOCK_CHARS
    return true
  }

  /** For one viewer that dropped the block up to `seq`, but has yet to get output before it. */
  skipBlock(seq: number): void {
    const dropped = this.blocks.findLast((block) => block.seq === seq)
    if (dropped) {
      dropped.isSkipped = true
    }
  }

  settle(reader: UnreadOutputReader, seq: number): void {
    if (seq > reader.settledSeq) {
      reader.settledSeq = seq
      this.trim()
    }
  }

  /** Reads what `reader` has yet to get. */
  readFor(reader: UnreadOutputReader): UnreadOutputScan {
    const scan = new UnreadOutputScan(this.blocks)
    scan.readTo(reader.settledSeq)
    return scan
  }

  /** The unfinished escape that the output up to `seq` ends in, read from the last block that starts outside of one. */
  openEscapeAt(seq: number): string {
    const { blocks } = this
    // The blocks do not note what an 8-bit control opens.
    const needsAll =
      blocks[0]?.read?.scan.isInSequence === true || blocks.some(({ data }) => C1.test(data))
    const from = blocks.findLastIndex(
      ({ startSeq, startsInEscape }) => startSeq <= seq && !startsInEscape
    )
    const scan = new UnreadOutputScan(needsAll ? blocks : blocks.slice(Math.max(from, 0)))
    scan.readTo(seq)
    return scan.openEscape
  }

  /**
   * After a reattach only an image knows an escape that began before this did. What this has up to the end of the image
   * must then be the end of that escape.
   */
  noteImageEscape(escape: string, seq: number): void {
    const { blocks } = this
    const startSeq = blocks[0]?.startSeq ?? this.endSeq
    if (!escape || seq < startSeq || seq > this.endSeq || this.openEscapeAt(seq)) {
      return
    }
    const scan = new UnreadOutputScan(blocks)
    scan.readTo(seq)
    const { text } = scan
    const start = escape.endsWith(text) ? escape.slice(0, escape.length - text.length) : ''
    let open = ''
    if (start && advanceWholeEscapeTail(start, text) === escape) {
      open = start
    } else if (mayBeCappedPartialEscapeTail(escape) && advanceWholeEscapeTail(escape, text)) {
      // Too long to be kept whole.
      open = escape
    } else {
      return
    }
    this.startIn(open, startSeq)
    for (const [index, block] of blocks.entries()) {
      const followsGap = index > 0 && block.followsGap
      this.openEscape = followsGap ? '' : this.openEscape
      this.blocks.push({
        ...block,
        startsInEscape: this.openEscape !== '',
        followsGap,
        read: undefined
      })
      this.openEscape = advanceWholeEscapeTail(this.openEscape, block.data)
      this.chars += block.data.length + BLOCK_CHARS
    }
  }

  /** So little that reading it takes no notable time. */
  get isShort(): boolean {
    return this.chars <= SHORT_CHARS
  }

  /** Reads some of it early, as all at once takes milliseconds; returns whether there is more. */
  readAhead(): boolean {
    const scan = new UnreadOutputScan(this.blocks)
    scan.readTo(Infinity, MAX_CHARS_READ_AHEAD)
    return !scan.isAtEnd
  }

  release(reader: UnreadOutputReader): void {
    this.readers.delete(reader)
    this.trim()
  }

  private noteNumbering(startSeq: number): void {
    if (this.numbering !== this.currentNumbering()) {
      this.numbering = this.currentNumbering()
      this.startIn('', startSeq)
      for (const reader of this.readers) {
        reader.settledSeq = startSeq
      }
    }
  }

  private startIn(openEscape: string, seq: number): void {
    this.blocks = openEscape ? [escapeBlock(openEscape, seq)] : []
    this.chars = this.blocks.length * (openEscape.length + BLOCK_CHARS)
    this.openEscape = openEscape
    this.checked = NONE_CHECKED
  }

  private trim(): void {
    const { blocks } = this
    const last = blocks.at(-1)
    let settledSeq = Infinity
    for (const reader of this.readers) {
      settledSeq = Math.min(settledSeq, reader.settledSeq)
    }
    if (!last || (settledSeq >= last.seq && !this.openEscape)) {
      this.startIn('', 0)
      return
    }
    // A viewer can stop inside an escape, so the text stays from where that one began.
    let count = 0
    let trimmed = 0
    let { blocks: index, chars } = this.checked
    for (; index < blocks.length; index += 1) {
      const { startSeq, startsInEscape, data } = blocks[index]!
      if (startSeq > settledSeq && this.chars - trimmed <= this.maxChars) {
        break
      }
      if (!startsInEscape) {
        count = index
        trimmed = chars
      }
      chars += data.length + BLOCK_CHARS
    }
    blocks.splice(0, count)
    // A full log is read on past what the slowest viewer has.
    const isFull = this.chars > this.maxChars
    this.chars -= trimmed
    this.checked = isFull ? NONE_CHECKED : { blocks: index - count, chars: chars - trimmed }
    if (this.chars > this.maxChars) {
      // One endless escape or block: what follows only needs to know whether an escape is open.
      this.startIn(this.openEscape, last.seq)
    }
  }
}

function escapeBlock(data: string, seq: number): Block {
  return {
    startSeq: seq,
    seq,
    data,
    startsInEscape: false,
    followsGap: true,
    isAfterLoss: false,
    isRewritten: true
  }
}

/** The unfinished escape that `text` ends in, long clipboard writes included. */
export function openEscapeOf(text: string): string {
  const signals = new CoveredOutputSignals()
  signals.read(text)
  return signals.openSequence || advanceWholeEscapeTail('', text) || signals.resumeSequence
}

export class UnreadOutputScan {
  /** All that this read, with a CAN for output that never came. */
  text = ''
  private scan = new CoveredOutputSignals()
  private textTail = ''
  private index = 0
  private readChars = 0

  constructor(private readonly blocks: readonly Block[]) {}

  get isAtEnd(): boolean {
    return this.index === this.blocks.length
  }

  /** The signals from where this stopped up to `seq`. With `maxNewChars` it keeps what it finds, and may stop earlier. */
  readTo(seq: number, maxNewChars = Infinity): string {
    let signals = ''
    let newChars = 0
    for (; this.index < this.blocks.length; this.index += 1, this.readChars = 0) {
      const block = this.blocks[this.index]!
      const { startSeq, data, followsGap, isRewritten, isSkipped, seq: endSeq, read } = block
      if (startSeq > seq || newChars >= maxNewChars) {
        break
      }
      const isWhole = endSeq <= seq
      const end = isWhole ? data.length : isRewritten ? 0 : seq - startSeq
      if (this.readChars === 0 && followsGap && this.index > 0) {
        this.scan = new CoveredOutputSignals()
        this.textTail = ''
        this.text += '\x18'
      }
      if (read && isWhole && this.readChars === 0) {
        signals += isSkipped ? '' : read.signals
        this.text += isSkipped ? '\x18' : data
        this.scan = read.scan.fork()
        this.textTail = read.textTail
      } else if (end > this.readChars) {
        const text = data.slice(this.readChars, end)
        const found = this.scan.read(text)
        signals += isSkipped ? '' : found
        this.textTail = advanceWholeEscapeTail(this.textTail, text)
        // The output behind a skipped block can still end a query that began in it.
        this.text += isSkipped ? `\x18${this.openEscape}` : text
        this.readChars = end
        if (maxNewChars < Infinity && read === undefined) {
          newChars += data.length + BLOCK_CHARS
          // Copying a long open string for each block would take quadratic time.
          block.read = this.scan.isInLongString
            ? null
            : { signals: found, scan: this.scan.fork(), textTail: this.textTail }
        }
      }
      if (!isWhole) {
        break
      }
    }
    return signals
  }

  /** The unfinished escape at the place that this has read to. */
  get openEscape(): string {
    return this.scan.openSequence || this.textTail || this.scan.resumeSequence
  }
}
