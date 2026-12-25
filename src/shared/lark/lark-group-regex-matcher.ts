// Bounded linear-time Thompson NFA compiler & matcher for Feishu/Lark group regex triggers.
import {
  parseLarkGroupRegexAst,
  type AnchorKind,
  type CharMatcher,
  type LarkGroupRegexErrorCode,
  type RegexAstNode
} from './lark-group-regex-ast'
import { matchesRegexAnchor, matchesRegexChar } from './lark-group-regex-char-match'

export {
  LARK_GROUP_REGEX_MAX_PATTERN_LENGTH,
  LARK_GROUP_REGEX_MAX_REPEAT,
  type LarkGroupRegexErrorCode
} from './lark-group-regex-ast'

export const LARK_GROUP_REGEX_MAX_STATES = 512
export const LARK_GROUP_REGEX_MAX_INPUT_CODEPOINTS = 4_096
export const LARK_GROUP_REGEX_MAX_EXEC_STEPS = 100_000
const PATTERN_CACHE_LIMIT = 128

type NfaState =
  | { readonly kind: 'match' }
  | { readonly kind: 'char'; readonly matcher: CharMatcher; readonly out: number }
  | { readonly kind: 'split'; readonly out1: number; readonly out2: number }
  | { readonly kind: 'anchor'; readonly anchor: AnchorKind; readonly out: number }

type PatchableState =
  | { kind: 'match' }
  | { kind: 'char'; matcher: CharMatcher; out: number }
  | { kind: 'split'; out1: number; out2: number }
  | { kind: 'anchor'; anchor: AnchorKind; out: number }

type Patch = { state: number; field: 'out' | 'out1' | 'out2' }
type Fragment = { start: number; outs: Patch[] }

export type CompiledLarkGroupRegex = {
  readonly pattern: string
  readonly start: number
  readonly states: readonly NfaState[]
}

export type LarkGroupRegexValidationResult =
  | { readonly ok: true; readonly pattern: string; readonly compiled: CompiledLarkGroupRegex }
  | { readonly ok: false; readonly code: LarkGroupRegexErrorCode }

class StateBudgetExceeded extends Error {}

class NfaBuilder {
  private readonly states: PatchableState[] = []

  build(pattern: string, ast: RegexAstNode): CompiledLarkGroupRegex {
    const frag = this.emit(ast)
    const matchState = this.push({ kind: 'match' })
    this.patch(frag.outs, matchState)
    return { pattern, start: frag.start, states: this.states }
  }

  private push(state: PatchableState): number {
    if (this.states.length >= LARK_GROUP_REGEX_MAX_STATES) {
      throw new StateBudgetExceeded()
    }
    this.states.push(state)
    return this.states.length - 1
  }

  private patch(outs: readonly Patch[], target: number): void {
    for (const p of outs) {
      const s = this.states[p.state]!
      if (p.field === 'out' && (s.kind === 'char' || s.kind === 'anchor')) {
        s.out = target
      } else if (p.field === 'out1' && s.kind === 'split') {
        s.out1 = target
      } else if (p.field === 'out2' && s.kind === 'split') {
        s.out2 = target
      }
    }
  }

  private emit(node: RegexAstNode): Fragment {
    switch (node.kind) {
      case 'empty': {
        const s = this.push({ kind: 'split', out1: -1, out2: -1 })
        return { start: s, outs: [{ state: s, field: 'out1' }] }
      }
      case 'char': {
        const s = this.push({ kind: 'char', matcher: node.matcher, out: -1 })
        return { start: s, outs: [{ state: s, field: 'out' }] }
      }
      case 'anchor': {
        const s = this.push({ kind: 'anchor', anchor: node.anchor, out: -1 })
        return { start: s, outs: [{ state: s, field: 'out' }] }
      }
      case 'seq': {
        let current = this.emit(node.items[0]!)
        for (let i = 1; i < node.items.length; i += 1) {
          const next = this.emit(node.items[i]!)
          this.patch(current.outs, next.start)
          current = { start: current.start, outs: next.outs }
        }
        return current
      }
      case 'alt': {
        let current = this.emit(node.branches[0]!)
        for (let i = 1; i < node.branches.length; i += 1) {
          const right = this.emit(node.branches[i]!)
          const split = this.push({ kind: 'split', out1: current.start, out2: right.start })
          current = { start: split, outs: [...current.outs, ...right.outs] }
        }
        return current
      }
      case 'repeat':
        return this.emitRepeat(node.child, node.min, node.max)
    }
  }

  private emitRepeat(child: RegexAstNode, min: number, max: number | null): Fragment {
    const parts: Fragment[] = []
    for (let i = 0; i < min; i += 1) {
      parts.push(this.emit(child))
    }
    if (max === null) {
      const loop = this.emit(child)
      const split = this.push({ kind: 'split', out1: loop.start, out2: -1 })
      this.patch(loop.outs, split)
      parts.push({ start: split, outs: [{ state: split, field: 'out2' }] })
    } else {
      for (let i = min; i < max; i += 1) {
        const opt = this.emit(child)
        const split = this.push({ kind: 'split', out1: opt.start, out2: -1 })
        parts.push({ start: split, outs: [...opt.outs, { state: split, field: 'out2' }] })
      }
    }
    if (parts.length === 0) {
      return this.emit({ kind: 'empty' })
    }
    let combined = parts[0]!
    for (let i = 1; i < parts.length; i += 1) {
      this.patch(combined.outs, parts[i]!.start)
      combined = { start: combined.start, outs: parts[i]!.outs }
    }
    return combined
  }
}

/** Runs an unanchored bounded Thompson NFA search; guaranteed O(N * S) with hard step cap. */
export function runCompiledLarkGroupRegex(
  compiled: CompiledLarkGroupRegex,
  text: string,
  limits?: { maxCodePoints?: number; maxSteps?: number }
): { matched: boolean; aborted: boolean } {
  const maxCodePoints = limits?.maxCodePoints ?? LARK_GROUP_REGEX_MAX_INPUT_CODEPOINTS
  const maxSteps = limits?.maxSteps ?? LARK_GROUP_REGEX_MAX_EXEC_STEPS
  const codePoints: number[] = []
  let truncated = false
  let nextAfterTruncated: number | undefined
  for (const ch of text) {
    if (codePoints.length >= maxCodePoints) {
      truncated = true
      nextAfterTruncated = ch.codePointAt(0)!
      break
    }
    codePoints.push(ch.codePointAt(0)!)
  }

  const { states, start } = compiled
  const visited = new Int32Array(states.length)
  let generation = 0
  let current: number[] = []
  let next: number[] = []
  let steps = 0
  const stack: number[] = []

  const addEpsilonClosure = (entry: number, pos: number, target: number[]): boolean => {
    stack.length = 0
    stack.push(entry)
    while (stack.length > 0) {
      const id = stack.pop()!
      if (id < 0 || visited[id] === generation) {
        continue
      }
      steps += 1
      if (steps > maxSteps) {
        return false
      }
      visited[id] = generation
      const state = states[id]!
      if (state.kind === 'split') {
        if (state.out2 >= 0) {
          stack.push(state.out2)
        }
        if (state.out1 >= 0) {
          stack.push(state.out1)
        }
      } else if (state.kind === 'anchor') {
        if (matchesRegexAnchor(state.anchor, codePoints, pos, truncated, nextAfterTruncated)) {
          stack.push(state.out)
        }
      } else {
        target.push(id)
      }
    }
    return true
  }

  // Unanchored search: inject `start` at each position alongside active NFA states.
  for (let pos = 0; pos <= codePoints.length; pos += 1) {
    generation += 1
    const expanded: number[] = []
    if (!addEpsilonClosure(start, pos, expanded)) {
      return { matched: false, aborted: true }
    }
    for (const id of current) {
      if (!addEpsilonClosure(id, pos, expanded)) {
        return { matched: false, aborted: true }
      }
    }
    for (const id of expanded) {
      if (states[id]!.kind === 'match') {
        return { matched: true, aborted: false }
      }
    }
    if (pos === codePoints.length) {
      break
    }
    const cp = codePoints[pos]!
    next.length = 0
    for (const id of expanded) {
      const state = states[id]!
      if (state.kind === 'char' && matchesRegexChar(state.matcher, cp)) {
        next.push(state.out)
      }
    }
    const swap = current
    current = next
    next = swap
  }
  return { matched: false, aborted: false }
}

const compiledCache = new Map<string, LarkGroupRegexValidationResult>()

function rememberCached(key: string, result: LarkGroupRegexValidationResult): void {
  if (compiledCache.has(key)) {
    compiledCache.delete(key)
  } else if (compiledCache.size >= PATTERN_CACHE_LIMIT) {
    const oldest = compiledCache.keys().next().value
    if (oldest !== undefined) {
      compiledCache.delete(oldest)
    }
  }
  compiledCache.set(key, result)
}

/** Validates and compiles a Feishu/Lark group regex trigger pattern; cached by trimmed source. */
export function validateLarkGroupRegexPattern(raw: string): LarkGroupRegexValidationResult {
  const key = raw.trim()
  const cached = compiledCache.get(key)
  if (cached) {
    return cached
  }
  const parsed = parseLarkGroupRegexAst(raw)
  let result: LarkGroupRegexValidationResult
  if (!parsed.ok) {
    result = parsed
  } else {
    try {
      const compiled = new NfaBuilder().build(parsed.pattern, parsed.ast)
      const emptyProbe = runCompiledLarkGroupRegex(compiled, '')
      result = emptyProbe.matched
        ? { ok: false, code: 'matches_empty' }
        : { ok: true, pattern: parsed.pattern, compiled }
    } catch (error) {
      result = {
        ok: false,
        code: error instanceof StateBudgetExceeded ? 'unsafe_pattern' : 'invalid_syntax'
      }
    }
  }
  rememberCached(key, result)
  return result
}

/** Safe, bounded match check; fails closed (false) for invalid, unsafe, or budget-exceeded patterns. */
export function matchesLarkGroupRegex(pattern: string, text: string): boolean {
  if (!text) {
    return false
  }
  const validated = validateLarkGroupRegexPattern(pattern)
  if (!validated.ok) {
    return false
  }
  return runCompiledLarkGroupRegex(validated.compiled, text).matched
}
