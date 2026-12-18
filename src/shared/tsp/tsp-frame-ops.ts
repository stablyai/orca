// Applies one untrusted frame op to a transaction; returns the rejection message, or undefined when applied or ignored.
import { stampTspAgeOrigins } from './tsp-age-origins'
import type { TspDocumentTransaction, TspDraftNode } from './tsp-document-transaction'
import { isTspRecord } from './tsp-prop-readers'
import { applyTspAdd, applyTspDel, applyTspMove } from './tsp-tree-ops'
import { isTspId } from './tsp-wire-decoding'
import type { TspRevealWhere, TspScrollBy } from './tsp-wire-messages'

const REVEAL_WHERE: readonly TspRevealWhere[] = ['start', 'end', 'nearest']
const SCROLL_BY: readonly TspScrollBy[] = [
  'line-up',
  'line-down',
  'page-up',
  'page-down',
  'start',
  'end'
]

function isOffset(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff
}

function textOf(node: TspDraftNode): string {
  return typeof node.props.text === 'string' ? node.props.text : ''
}

function applyTextEdit(tx: TspDocumentTransaction, op: readonly unknown[]): string | undefined {
  const [name, id, a, b, c] = op
  if (!isTspId(id)) {
    return `malformed ${String(name)} op`
  }
  if (name === 'text') {
    if ((a !== 'append' && a !== 'replace') || typeof b !== 'string') {
      return 'malformed text op'
    }
    const node = tx.draft(id)
    if (!node) {
      return `unknown id ${id}`
    }
    node.props.text = a === 'append' ? textOf(node) + b : b
    return undefined
  }
  if (!isOffset(a) || !isOffset(b) || typeof c !== 'string') {
    return 'malformed splice op'
  }
  const node = tx.draft(id)
  if (!node) {
    return `unknown id ${id}`
  }
  const text = textOf(node)
  if (a + b > text.length) {
    return `splice ${a}+${b} past the end of ${id}`
  }
  if (isLowSurrogate(text.charCodeAt(a)) || isLowSurrogate(text.charCodeAt(a + b))) {
    return `splice ${a}+${b} splits a surrogate pair in ${id}`
  }
  node.props.text = text.slice(0, a) + c + text.slice(a + b)
  return undefined
}

function applySet(
  tx: TspDocumentTransaction,
  op: readonly unknown[],
  now: number
): string | undefined {
  const [, id, props] = op
  if (!isTspId(id) || !isTspRecord(props)) {
    return 'malformed set op'
  }
  const node = tx.draft(id)
  if (!node) {
    return `unknown id ${id}`
  }
  for (const [key, value] of Object.entries(props)) {
    if (value === null) {
      delete node.props[key]
    } else {
      node.props[key] = value
    }
  }
  node.receivedAt = now
  node.ageOrigins = stampTspAgeOrigins(node.ageOrigins, props, now)
  return undefined
}

function applyViewCommand(tx: TspDocumentTransaction, op: readonly unknown[]): string | undefined {
  const [name, id, arg] = op
  if (!isTspId(id)) {
    return `malformed ${String(name)} op`
  }
  if (!tx.get(id)) {
    return `unknown id ${id}`
  }
  if (name === 'reveal') {
    const where = REVEAL_WHERE.find((value) => value === arg)
    if (!where) {
      return 'malformed reveal op'
    }
    tx.commands.push({ type: 'reveal', id, where })
    return undefined
  }
  const by = SCROLL_BY.find((value) => value === arg)
  if (!by) {
    return 'malformed scroll op'
  }
  tx.commands.push({ type: 'scroll', id, by })
  return undefined
}

/** Unknown op names are ignored, as the protocol ignores unknown fields and verbs. */
export function applyTspOp(
  tx: TspDocumentTransaction,
  op: unknown,
  now: number
): string | undefined {
  if (!Array.isArray(op) || typeof op[0] !== 'string') {
    return 'malformed op'
  }
  switch (op[0]) {
    case 'add':
      return applyTspAdd(tx, op, now)
    case 'set':
      return applySet(tx, op, now)
    case 'text':
    case 'splice':
      return applyTextEdit(tx, op)
    case 'move':
      return applyTspMove(tx, op)
    case 'del':
      return applyTspDel(tx, op[1])
    case 'settle': {
      const id: unknown = op[1]
      if (!isTspId(id)) {
        return 'malformed settle op'
      }
      const node = tx.get(id)
      if (!node) {
        return `unknown id ${id}`
      }
      if (!node.settled) {
        const draft = tx.draft(id)
        if (draft) {
          draft.settled = true
        }
      }
      return undefined
    }
    case 'focus': {
      const id: unknown = op[1]
      if (id !== null && !isTspId(id)) {
        return 'malformed focus op'
      }
      if (id !== null && !tx.get(id)) {
        return `unknown id ${id}`
      }
      tx.focus = id
      return undefined
    }
    case 'reveal':
    case 'scroll':
      return applyViewCommand(tx, op)
    case 'suspend':
      tx.suspended = true
      return undefined
    case 'resume':
      tx.suspended = false
      return undefined
    default:
      return undefined
  }
}
