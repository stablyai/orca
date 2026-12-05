import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import type { AiReviewFinding, AiReviewSeverity } from './ai-review-types'

const GENERAL_NOTE_MAX_CHARS = 8_000

// A Map, so inherited keys such as "constructor" never read as a severity.
const SEVERITY_ALIASES: ReadonlyMap<string, AiReviewSeverity> = new Map<string, AiReviewSeverity>([
  ['blocker', 'blocker'],
  ['critical', 'blocker'],
  ['high', 'blocker'],
  ['error', 'blocker'],
  ['should-fix', 'should-fix'],
  ['should_fix', 'should-fix'],
  ['shouldfix', 'should-fix'],
  ['major', 'should-fix'],
  ['medium', 'should-fix'],
  ['warning', 'should-fix'],
  ['nit', 'nit'],
  ['minor', 'nit'],
  ['low', 'nit'],
  ['note', 'note'],
  ['info', 'note']
])

function lineNumber() {
  return z.coerce.number().int().nonnegative()
}

const RawFindingSchema = lazyZodSchema(() =>
  z.object({
    file: z.string().trim().min(1),
    line: lineNumber().optional(),
    endLine: lineNumber().optional(),
    startLine: lineNumber().optional(),
    severity: z.string().optional(),
    title: z.string().trim().optional(),
    body: z.string().trim().optional()
  })
)

export type AiReviewParseResult = {
  findings: AiReviewFinding[]
  /** Output (or the part of it) that could not be read as findings; shown as one general note. */
  generalNote?: string
}

function normalizePath(file: string): string {
  return file.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')
}

function toFinding(raw: z.infer<typeof RawFindingSchema>): AiReviewFinding | null {
  const key = (raw.severity ?? 'should-fix').trim().toLowerCase()
  const severity = SEVERITY_ALIASES.get(key)
  const title = raw.title || raw.body?.split('\n')[0] || ''
  if (!severity || !title) {
    return null
  }
  const first = raw.startLine ?? raw.line ?? 0
  const last = raw.endLine !== undefined && raw.endLine >= first ? raw.endLine : first
  return {
    filePath: normalizePath(raw.file),
    lineNumber: last,
    ...(first > 0 && first < last ? { startLine: first } : {}),
    severity,
    title: title.slice(0, 300),
    body: raw.body || title
  }
}

function candidateJsonTexts(output: string): string[] {
  const trimmed = output.trim()
  const candidates = [trimmed]
  for (const match of trimmed.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)) {
    candidates.push(match[1].trim())
  }
  const start = trimmed.search(/[[{]/)
  const end = Math.max(trimmed.lastIndexOf(']'), trimmed.lastIndexOf('}'))
  if (start !== -1 && end > start) {
    candidates.push(trimmed.slice(start, end + 1))
  }
  return candidates
}

function findingsArray(value: unknown): unknown[] | null {
  if (Array.isArray(value)) {
    return value
  }
  if (value && typeof value === 'object' && 'findings' in value && Array.isArray(value.findings)) {
    return value.findings
  }
  return null
}

function clip(text: string): string {
  return text.length > GENERAL_NOTE_MAX_CHARS
    ? `${text.slice(0, GENERAL_NOTE_MAX_CHARS)}\n[output truncated]`
    : text
}

/** Validates a reviewer's reply; nothing is dropped silently: unreadable output or items become the general note. */
export function parseAiReviewOutput(output: string): AiReviewParseResult {
  const text = output.trim()
  if (!text) {
    return { findings: [] }
  }
  for (const candidate of candidateJsonTexts(text)) {
    let parsed: unknown
    try {
      parsed = JSON.parse(candidate)
    } catch {
      continue
    }
    const items = findingsArray(parsed)
    if (!items) {
      continue
    }
    const findings: AiReviewFinding[] = []
    const rejected: unknown[] = []
    for (const item of items) {
      const raw = RawFindingSchema.safeParse(item)
      const finding = raw.success ? toFinding(raw.data) : null
      if (finding) {
        findings.push(finding)
      } else {
        rejected.push(item)
      }
    }
    return rejected.length
      ? { findings, generalNote: clip(JSON.stringify(rejected, null, 2)) }
      : { findings }
  }
  return { findings: [], generalNote: clip(text) }
}
