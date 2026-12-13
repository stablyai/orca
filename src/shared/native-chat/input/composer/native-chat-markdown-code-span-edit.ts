import { mapOffset, type MarkdownTextChange } from './native-chat-markdown-lines'
import { selectedLines } from './native-chat-markdown-code-block-edit'
import type { MarkdownTextEdit } from './native-chat-markdown-line-edits'

export function ticksBefore(text: string, at: number, stop = 0): number {
  let count = 0
  while (at - count > stop && text[at - count - 1] === '`') {
    count++
  }
  return count
}

export function ticksAfter(text: string, at: number, stop = text.length): number {
  let count = 0
  while (at + count < stop && text[at + count] === '`') {
    count++
  }
  return count
}

export function codeSpanRanges(text: string, from: number, to: number): [number, number][] {
  const runs: { at: number; ticks: number; escaped: number; paragraph: number }[] = []
  const byLength = new Map<string, number[]>()
  const blankLine = /[ \t]*(?:\n|$)/y
  let paragraph = 0
  for (let at = from; at < to; at++) {
    if (text[at] === '\n') {
      blankLine.lastIndex = at + 1
      paragraph += blankLine.test(text) ? 1 : 0
    } else if (text[at] === '`') {
      const ticks = ticksAfter(text, at, to)
      let slashes = 0
      while (text[at - slashes - 1] === '\\') {
        slashes++
      }
      const sameLength = byLength.get(`${paragraph}:${ticks}`) ?? []
      sameLength.push(runs.length)
      byLength.set(`${paragraph}:${ticks}`, sameLength)
      runs.push({ at, ticks, escaped: slashes % 2, paragraph })
      at += ticks - 1
    }
  }
  const ranges: [number, number][] = []
  for (let index = 0; index < runs.length; index++) {
    const { at, ticks, escaped, paragraph: block } = runs[index]
    const candidates = byLength.get(`${block}:${ticks - escaped}`) ?? []
    let low = 0
    let high = candidates.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (candidates[middle] <= index) {
        low = middle + 1
      } else {
        high = middle
      }
    }
    if (ticks - escaped > 0 && low < candidates.length) {
      const closing = runs[candidates[low]]
      ranges.push([at + escaped, closing.at + closing.ticks])
      index = candidates[low]
    }
  }
  return ranges
}

export function unwrapCode(text: string, from: number, to: number): MarkdownTextEdit | null {
  const multiline = text.slice(from, to).includes('\n')
  return unwrapCodeSpan(text, from, to) ?? (multiline ? unwrapCodeLines(text, from, to) : null)
}

function unwrapCodeSpan(text: string, from: number, to: number): MarkdownTextEdit | null {
  for (const pad of [0, 1]) {
    if (pad === 1 && (text[from - 1] !== ' ' || text[to] !== ' ')) {
      continue
    }
    const open = ticksBefore(text, from - pad)
    const close = ticksAfter(text, to + pad)
    const inner = text.slice(from, to).match(/`+/g) ?? []
    if (open > 0 && open === close && !inner.some((ticks) => ticks.length === open)) {
      const size = open + pad
      const changes = [
        { from: from - size, to: from, text: '' },
        { from: to, to: to + size, text: '' }
      ]
      return { changes: changes, selection: { start: from - size, end: to - size } }
    }
  }
  return null
}

function unwrapCodeLines(text: string, from: number, to: number): MarkdownTextEdit | null {
  const changes: MarkdownTextChange[] = []
  for (const line of selectedLines(text, from, to)) {
    const start = Math.max(line.start, from)
    const stop = Math.min(line.end, to)
    const padBefore = text[start - 1] === ' ' && text[start - 2] === '`' ? 1 : 0
    const padAfter = text[stop] === ' ' && text[stop + 1] === '`' ? 1 : 0
    const a = start - padBefore - ticksBefore(text, start - padBefore, line.start)
    const b = stop + padAfter + ticksAfter(text, stop + padAfter, line.end)
    const run = text.slice(a, b)
    const lead = run.length - run.trimStart().length
    const body = run.trim()
    if (body !== '') {
      const span = codeSpan(body)
      if (!span) {
        return null
      }
      const at = a + lead
      changes.push({ from: at, to: at + span.open, text: '' })
      changes.push({ from: at + body.length - span.close, to: at + body.length, text: '' })
    }
  }
  return changes.length > 0
    ? { changes, selection: { start: mapOffset(changes, from), end: mapOffset(changes, to) } }
    : null
}

function codeSpan(body: string): { open: number; close: number } | null {
  const ticks = ticksAfter(body, 0)
  if (ticks === 0 || body.length < ticks * 2 || ticksBefore(body, body.length) !== ticks) {
    return null
  }
  const inner = body.slice(ticks, body.length - ticks)
  const padded = inner.length >= 2 && inner.startsWith(' ') && inner.endsWith(' ')
  const pad = padded && /^ `|` $/.test(inner) ? 1 : 0
  if ((inner.match(/`+/g) ?? []).some((run) => run.length === ticks)) {
    return null
  }
  return { open: ticks + pad, close: ticks + pad }
}
