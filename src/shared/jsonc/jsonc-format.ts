// Adapted from jsonc-parser (MIT), Copyright (c) Microsoft Corporation. See ./LICENSE.

import { JsoncScanner } from './jsonc-scanner'
import {
  SCAN_ERROR_NONE,
  SYNTAX_BLOCK_COMMENT,
  SYNTAX_CLOSE_BRACE,
  SYNTAX_CLOSE_BRACKET,
  SYNTAX_COLON,
  SYNTAX_COMMA,
  SYNTAX_EOF,
  SYNTAX_FALSE,
  SYNTAX_LINE_BREAK,
  SYNTAX_LINE_COMMENT,
  SYNTAX_NULL,
  SYNTAX_NUMERIC,
  SYNTAX_OPEN_BRACE,
  SYNTAX_OPEN_BRACKET,
  SYNTAX_STRING,
  SYNTAX_TRIVIA,
  SYNTAX_TRUE,
  SYNTAX_UNKNOWN,
  type Edit,
  type FormattingOptions,
  type Range,
  type SyntaxKindCode
} from './jsonc-types'

let spaceCache: string[] | null = null
let lfSpaceCache: string[] | null = null
let crlfSpaceCache: string[] | null = null
let lfTabCache: string[] | null = null
let crlfTabCache: string[] | null = null

function cachedSpace(count: number): string {
  if (count <= 0) {
    return ''
  }
  if (count < 24) {
    if (spaceCache === null) {
      spaceCache = []
      for (let i = 0; i < 24; i++) {
        spaceCache.push(' '.repeat(i))
      }
    }
    return spaceCache[count]!
  }
  return ' '.repeat(count)
}

function cachedBreakAndIndent(eol: string, insertSpaces: boolean, count: number): string {
  if (count <= 0) {
    return eol
  }
  if (count < 32 && (eol === '\n' || eol === '\r\n')) {
    if (insertSpaces) {
      if (eol === '\n') {
        if (lfSpaceCache === null) {
          lfSpaceCache = []
          for (let i = 0; i < 32; i++) {
            lfSpaceCache.push(`\n${' '.repeat(i)}`)
          }
        }
        return lfSpaceCache[count]!
      }
      if (crlfSpaceCache === null) {
        crlfSpaceCache = []
        for (let i = 0; i < 32; i++) {
          crlfSpaceCache.push(`\r\n${' '.repeat(i)}`)
        }
      }
      return crlfSpaceCache[count]!
    }
    if (count < 16) {
      if (eol === '\n') {
        if (lfTabCache === null) {
          lfTabCache = []
          for (let i = 0; i < 16; i++) {
            lfTabCache.push(`\n${'\t'.repeat(i)}`)
          }
        }
        return lfTabCache[count]!
      }
      if (crlfTabCache === null) {
        crlfTabCache = []
        for (let i = 0; i < 16; i++) {
          crlfTabCache.push(`\r\n${'\t'.repeat(i)}`)
        }
      }
      return crlfTabCache[count]!
    }
  }
  return eol + (insertSpaces ? cachedSpace(count) : '\t'.repeat(count))
}

export function isEOL(text: string, offset: number): boolean {
  if (offset < 0 || offset >= text.length) {
    return true
  }
  const ch = text.charCodeAt(offset)
  return ch === 0x0a || ch === 0x0d
}

function getEOL(options: FormattingOptions, text: string): string {
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    if (ch === 0x0d) {
      return i + 1 < text.length && text.charCodeAt(i + 1) === 0x0a ? '\r\n' : '\r'
    }
    if (ch === 0x0a) {
      return '\n'
    }
  }
  return options.eol || '\n'
}

function normalizeTabSize(tabSize: number | undefined): number {
  return typeof tabSize === 'number' && Number.isFinite(tabSize) && tabSize >= 1
    ? Math.floor(tabSize)
    : 4
}

function computeIndentLevel(content: string, options: FormattingOptions): number {
  let i = 0
  let nChars = 0
  const tabSize = normalizeTabSize(options.tabSize)
  while (i < content.length) {
    const ch = content.charCodeAt(i)
    if (ch === 0x20) {
      nChars++
    } else if (ch === 0x09) {
      nChars += tabSize
    } else {
      break
    }
    i++
  }
  return Math.floor(nChars / tabSize)
}

class JsoncFormatter {
  readonly documentText: string
  readonly hasRange: boolean
  readonly rangeStart: number
  readonly rangeEnd: number
  readonly formatTextStart: number
  readonly initialIndentLevel: number
  readonly eol: string
  readonly insertSpaces: boolean
  readonly indentSize: number
  readonly keepLines: boolean
  readonly insertFinalNewline: boolean
  readonly scanner: JsoncScanner
  readonly edits: Edit[] = []
  numberLineBreaks = 0
  indentLevel = 0
  hasError = false

  constructor(
    documentText: string,
    range: Range | undefined,
    options: FormattingOptions,
    keepLines: boolean
  ) {
    this.documentText = documentText
    this.hasRange = range !== undefined
    let formatText: string
    if (range !== undefined) {
      const rangeStart = Math.max(0, Math.min(range.offset, documentText.length))
      const rangeEnd = Math.max(
        rangeStart,
        Math.min(range.offset + range.length, documentText.length)
      )
      this.rangeStart = rangeStart
      this.rangeEnd = rangeEnd
      let start = rangeStart
      while (start > 0 && !isEOL(documentText, start - 1)) {
        start--
      }
      let endOffset = rangeEnd
      while (endOffset < documentText.length && !isEOL(documentText, endOffset)) {
        endOffset++
      }
      this.formatTextStart = start
      formatText = documentText.slice(start, endOffset)
      this.initialIndentLevel = computeIndentLevel(formatText, options)
    } else {
      formatText = documentText
      this.initialIndentLevel = 0
      this.formatTextStart = 0
      this.rangeStart = 0
      this.rangeEnd = documentText.length
    }
    this.eol = getEOL(options, documentText)
    this.insertSpaces = Boolean(options.insertSpaces)
    const tabSize = normalizeTabSize(options.tabSize)
    this.indentSize = this.insertSpaces ? tabSize : 1
    this.keepLines = keepLines
    this.insertFinalNewline = Boolean(options.insertFinalNewline)
    this.scanner = new JsoncScanner(formatText, false)
  }

  private indentString(level: number): string {
    if (level <= 0) {
      return ''
    }
    return this.insertSpaces ? cachedSpace(this.indentSize * level) : '\t'.repeat(level)
  }

  private newLinesAndIndent(): string {
    const level = this.initialIndentLevel + this.indentLevel
    const count = level <= 0 ? 0 : this.indentSize * level
    if (this.numberLineBreaks > 1) {
      return (
        this.eol.repeat(this.numberLineBreaks) +
        (count === 0 ? '' : this.insertSpaces ? cachedSpace(count) : '\t'.repeat(count))
      )
    }
    return cachedBreakAndIndent(this.eol, this.insertSpaces, count)
  }

  private scanNext(): SyntaxKindCode {
    let token = this.scanner.scanNext()
    this.numberLineBreaks = 0
    while (token === SYNTAX_TRIVIA || token === SYNTAX_LINE_BREAK) {
      if (token === SYNTAX_LINE_BREAK) {
        this.numberLineBreaks = this.keepLines ? this.numberLineBreaks + 1 : 1
      }
      token = this.scanner.scanNext()
    }
    this.hasError = token === SYNTAX_UNKNOWN || this.scanner.scanError !== SCAN_ERROR_NONE
    return token
  }

  private addEdit(text: string, startOffset: number, endOffset: number): void {
    if (
      !this.hasError &&
      (!this.hasRange || (startOffset < this.rangeEnd && endOffset > this.rangeStart)) &&
      this.documentText.slice(startOffset, endOffset) !== text
    ) {
      this.edits.push({ offset: startOffset, length: endOffset - startOffset, content: text })
    }
  }

  private computeBetweenTokens(
    firstToken: SyntaxKindCode,
    secondToken: SyntaxKindCode,
    initialReplace: string,
    needsLineBreak: boolean
  ): string {
    let replaceContent = initialReplace
    if (secondToken === SYNTAX_CLOSE_BRACE) {
      if (firstToken !== SYNTAX_OPEN_BRACE) {
        this.indentLevel--
      }
      if (
        (this.keepLines && this.numberLineBreaks > 0) ||
        (!this.keepLines && firstToken !== SYNTAX_OPEN_BRACE)
      ) {
        replaceContent = this.newLinesAndIndent()
      } else if (this.keepLines) {
        replaceContent = ' '
      }
    } else if (secondToken === SYNTAX_CLOSE_BRACKET) {
      if (firstToken !== SYNTAX_OPEN_BRACKET) {
        this.indentLevel--
      }
      if (
        (this.keepLines && this.numberLineBreaks > 0) ||
        (!this.keepLines && firstToken !== SYNTAX_OPEN_BRACKET)
      ) {
        replaceContent = this.newLinesAndIndent()
      } else if (this.keepLines) {
        replaceContent = ' '
      }
    } else {
      switch (firstToken) {
        case SYNTAX_OPEN_BRACKET:
        case SYNTAX_OPEN_BRACE:
          this.indentLevel++
          replaceContent =
            !this.keepLines || this.numberLineBreaks > 0 ? this.newLinesAndIndent() : ' '
          break
        case SYNTAX_COMMA:
          replaceContent =
            !this.keepLines || this.numberLineBreaks > 0 ? this.newLinesAndIndent() : ' '
          break
        case SYNTAX_LINE_COMMENT:
          replaceContent = this.newLinesAndIndent()
          break
        case SYNTAX_BLOCK_COMMENT:
          if (this.numberLineBreaks > 0) {
            replaceContent = this.newLinesAndIndent()
          } else if (!needsLineBreak) {
            replaceContent = ' '
          }
          break
        case SYNTAX_COLON:
          if (this.keepLines && this.numberLineBreaks > 0) {
            replaceContent = this.newLinesAndIndent()
          } else if (!needsLineBreak) {
            replaceContent = ' '
          }
          break
        case SYNTAX_STRING:
          if (this.keepLines && this.numberLineBreaks > 0) {
            replaceContent = this.newLinesAndIndent()
          } else if (secondToken === SYNTAX_COLON && !needsLineBreak) {
            replaceContent = ''
          }
          break
        case SYNTAX_NULL:
        case SYNTAX_TRUE:
        case SYNTAX_FALSE:
        case SYNTAX_NUMERIC:
        case SYNTAX_CLOSE_BRACE:
        case SYNTAX_CLOSE_BRACKET:
          if (this.keepLines && this.numberLineBreaks > 0) {
            replaceContent = this.newLinesAndIndent()
          } else if (
            (secondToken === SYNTAX_LINE_COMMENT || secondToken === SYNTAX_BLOCK_COMMENT) &&
            !needsLineBreak
          ) {
            replaceContent = ' '
          } else if (secondToken !== SYNTAX_COMMA && secondToken !== SYNTAX_EOF) {
            this.hasError = true
          }
          break
        case SYNTAX_UNKNOWN:
          this.hasError = true
          break
        case SYNTAX_LINE_BREAK:
        case SYNTAX_TRIVIA:
        case SYNTAX_EOF:
          break
      }
      if (
        this.numberLineBreaks > 0 &&
        (secondToken === SYNTAX_LINE_COMMENT || secondToken === SYNTAX_BLOCK_COMMENT)
      ) {
        replaceContent = this.newLinesAndIndent()
      }
    }

    if (secondToken === SYNTAX_EOF) {
      replaceContent =
        this.keepLines && this.numberLineBreaks > 0
          ? this.newLinesAndIndent()
          : this.insertFinalNewline
            ? this.eol
            : ''
    }
    return replaceContent
  }

  run(): Edit[] {
    let firstToken = this.scanNext()
    if (this.keepLines && this.numberLineBreaks > 0) {
      this.addEdit(this.eol.repeat(this.numberLineBreaks), 0, 0)
    }
    if (firstToken !== SYNTAX_EOF) {
      const firstTokenStart = this.scanner.tokenOffset + this.formatTextStart
      this.addEdit(
        this.indentString(this.initialIndentLevel),
        this.formatTextStart,
        firstTokenStart
      )
    }

    while (firstToken !== SYNTAX_EOF) {
      let firstTokenEnd = this.scanner.pos + this.formatTextStart
      let secondToken = this.scanNext()
      let replaceContent = ''
      let needsLineBreak = false
      while (
        this.numberLineBreaks === 0 &&
        (secondToken === SYNTAX_LINE_COMMENT || secondToken === SYNTAX_BLOCK_COMMENT)
      ) {
        const commentTokenStart = this.scanner.tokenOffset + this.formatTextStart
        this.addEdit(' ', firstTokenEnd, commentTokenStart)
        firstTokenEnd = this.scanner.pos + this.formatTextStart
        needsLineBreak = secondToken === SYNTAX_LINE_COMMENT
        replaceContent = needsLineBreak ? this.newLinesAndIndent() : ''
        secondToken = this.scanNext()
      }
      replaceContent = this.computeBetweenTokens(
        firstToken,
        secondToken,
        replaceContent,
        needsLineBreak
      )
      const secondTokenStart = this.scanner.tokenOffset + this.formatTextStart
      this.addEdit(replaceContent, firstTokenEnd, secondTokenStart)
      firstToken = secondToken
    }
    return this.edits
  }
}

export function formatWithKeepLines(
  documentText: string,
  range: Range | undefined,
  options: FormattingOptions,
  keepLines: boolean
): Edit[] {
  return new JsoncFormatter(documentText, range, options, keepLines).run()
}

export function format(
  documentText: string,
  range: Range | undefined,
  options: FormattingOptions
): Edit[] {
  return new JsoncFormatter(documentText, range, options, Boolean(options.keepLines)).run()
}
