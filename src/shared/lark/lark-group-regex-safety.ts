// Static ReDoS and complexity analyzer for parsed Feishu/Lark group regex ASTs.
import type { RegexAstNode } from './lark-group-regex-ast'

const MAX_ADJACENT_UNBOUNDED = 2
const MAX_TOTAL_UNBOUNDED_PER_BRANCH = 8

type SafetySummary = {
  /** Contains a variable-width repetition (`min < max` or unbounded). */
  hasVariableWidth: boolean
  /** Can match the empty string. */
  nullable: boolean
  /** Contains an alternation whose branches can overlap or repeat ambiguously. */
  hasAlt: boolean
}

function analyzeNode(node: RegexAstNode): SafetySummary | null {
  switch (node.kind) {
    case 'empty':
    case 'anchor':
      return { hasVariableWidth: false, nullable: true, hasAlt: false }
    case 'char':
      return { hasVariableWidth: false, nullable: false, hasAlt: false }
    case 'seq': {
      let hasVariableWidth = false
      let nullable = true
      let hasAlt = false
      let adjacentUnbounded = 0
      let totalUnbounded = 0
      for (const item of node.items) {
        const sub = analyzeNode(item)
        if (!sub) {
          return null
        }
        hasVariableWidth ||= sub.hasVariableWidth
        nullable &&= sub.nullable
        hasAlt ||= sub.hasAlt
        if (item.kind === 'repeat' && item.max === null) {
          adjacentUnbounded += 1
          totalUnbounded += 1
          if (
            adjacentUnbounded > MAX_ADJACENT_UNBOUNDED ||
            totalUnbounded > MAX_TOTAL_UNBOUNDED_PER_BRANCH
          ) {
            return null
          }
        } else if (!sub.nullable) {
          adjacentUnbounded = 0
        }
      }
      return { hasVariableWidth, nullable, hasAlt }
    }
    case 'alt': {
      let hasVariableWidth = false
      let nullable = false
      for (const branch of node.branches) {
        const sub = analyzeNode(branch)
        if (!sub) {
          return null
        }
        hasVariableWidth ||= sub.hasVariableWidth
        nullable ||= sub.nullable
      }
      return { hasVariableWidth, nullable, hasAlt: true }
    }
    case 'repeat': {
      const child = analyzeNode(node.child)
      if (!child) {
        return null
      }
      const repeatsMultiple = node.max === null || node.max > 1
      const isVariable = node.max === null || node.min < node.max
      // Reject classic nested quantifiers (`(a+)+`, `([a-z]+)*`) and quantified nullable/alternating groups (`(a|aa)+`).
      if (repeatsMultiple && (child.hasVariableWidth || child.nullable || child.hasAlt)) {
        return null
      }
      return {
        hasVariableWidth: isVariable || child.hasVariableWidth,
        nullable: node.min === 0 || child.nullable,
        hasAlt: child.hasAlt
      }
    }
  }
}

/** Returns true when the AST passes static catastrophic-backtracking checks. */
export function isLarkGroupRegexAstSafe(ast: RegexAstNode): boolean {
  return analyzeNode(ast) !== null
}
