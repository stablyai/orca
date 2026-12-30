// Adapted from jsonc-parser (MIT), Copyright (c) Microsoft Corporation. See ./LICENSE.

import {
  PARSE_ERROR_INVALID_CHARACTER,
  PARSE_ERROR_INVALID_ESCAPE_CHARACTER,
  PARSE_ERROR_INVALID_UNICODE,
  PARSE_ERROR_UNEXPECTED_END_OF_COMMENT,
  PARSE_ERROR_UNEXPECTED_END_OF_NUMBER,
  PARSE_ERROR_UNEXPECTED_END_OF_STRING,
  SCAN_ERROR_INVALID_CHARACTER,
  SCAN_ERROR_INVALID_ESCAPE_CHARACTER,
  SCAN_ERROR_INVALID_UNICODE,
  SCAN_ERROR_NONE,
  SCAN_ERROR_UNEXPECTED_END_OF_COMMENT,
  SCAN_ERROR_UNEXPECTED_END_OF_NUMBER,
  SCAN_ERROR_UNEXPECTED_END_OF_STRING,
  type Node,
  type NodeType,
  type ParseErrorCodeValue,
  type ScanErrorCode
} from './jsonc-types'

export function mapScanError(
  scanError: ScanErrorCode,
  disallowComments: boolean
): ParseErrorCodeValue | 0 {
  switch (scanError) {
    case SCAN_ERROR_NONE:
      return 0
    case SCAN_ERROR_INVALID_UNICODE:
      return PARSE_ERROR_INVALID_UNICODE
    case SCAN_ERROR_INVALID_ESCAPE_CHARACTER:
      return PARSE_ERROR_INVALID_ESCAPE_CHARACTER
    case SCAN_ERROR_UNEXPECTED_END_OF_NUMBER:
      return PARSE_ERROR_UNEXPECTED_END_OF_NUMBER
    case SCAN_ERROR_UNEXPECTED_END_OF_COMMENT:
      return disallowComments ? 0 : PARSE_ERROR_UNEXPECTED_END_OF_COMMENT
    case SCAN_ERROR_UNEXPECTED_END_OF_STRING:
      return PARSE_ERROR_UNEXPECTED_END_OF_STRING
    case SCAN_ERROR_INVALID_CHARACTER:
      return PARSE_ERROR_INVALID_CHARACTER
  }
}

export function getNodeType(value: unknown): NodeType {
  switch (typeof value) {
    case 'boolean':
      return 'boolean'
    case 'number':
      return 'number'
    case 'string':
      return 'string'
    case 'object':
      if (!value) {
        return 'null'
      }
      return Array.isArray(value) ? 'array' : 'object'
    case 'bigint':
    case 'function':
    case 'symbol':
    case 'undefined':
      return 'null'
  }
}

export function findNodeAtLocation(
  root: Node | undefined,
  path: readonly (string | number)[]
): Node | undefined {
  if (!root) {
    return undefined
  }
  let node: Node = root
  for (let i = 0; i < path.length; i++) {
    const segment = path[i]!
    if (typeof segment === 'string') {
      if (node.type !== 'object' || !Array.isArray(node.children)) {
        return undefined
      }
      let found = false
      for (let j = 0; j < node.children.length; j++) {
        const prop = node.children[j]!
        if (
          Array.isArray(prop.children) &&
          prop.children.length === 2 &&
          prop.children[0]!.value === segment
        ) {
          node = prop.children[1]!
          found = true
          break
        }
      }
      if (!found) {
        return undefined
      }
    } else {
      const idx = Math.trunc(segment)
      const children = node.children
      if (
        node.type !== 'array' ||
        idx !== segment ||
        idx < 0 ||
        !Array.isArray(children) ||
        idx >= children.length
      ) {
        return undefined
      }
      node = children[idx]!
    }
  }
  return node
}

export function getNodeValue(node: Node): unknown {
  switch (node.type) {
    case 'array': {
      const children = node.children ?? []
      const out: unknown[] = []
      for (let i = 0; i < children.length; i++) {
        out.push(getNodeValue(children[i]!))
      }
      return out
    }
    case 'object': {
      const obj: Record<string, unknown> = Object.create(null)
      const children = node.children ?? []
      for (let i = 0; i < children.length; i++) {
        const prop = children[i]!
        const propChildren = prop.children
        const keyNode = propChildren?.[0]
        const valueNode = propChildren?.[1]
        if (keyNode && valueNode && typeof keyNode.value === 'string') {
          obj[keyNode.value] = getNodeValue(valueNode)
        }
      }
      return obj
    }
    case 'null':
    case 'string':
    case 'number':
    case 'boolean':
      return node.value
    case 'property':
      return undefined
  }
}

function pushReplacedBlockComment(
  parts: string[],
  text: string,
  start: number,
  end: number,
  replaceCh: string
): void {
  let runStart = start
  let i = start
  while (i < end) {
    const ch = text.charCodeAt(i)
    if (ch === 0x0a || ch === 0x0d) {
      if (i > runStart) {
        parts.push(replaceCh.repeat(i - runStart))
      }
      const lbStart = i
      i++
      while (i < end) {
        const c2 = text.charCodeAt(i)
        if (c2 !== 0x0a && c2 !== 0x0d) {
          break
        }
        i++
      }
      parts.push(text.slice(lbStart, i))
      runStart = i
    } else {
      i++
    }
  }
  if (i > runStart) {
    parts.push(replaceCh.repeat(i - runStart))
  }
}

export function stripComments(text: string, replaceCh?: string): string {
  const len = text.length
  let parts: string[] | null = null
  let offset = 0
  let p = 0
  while (p < len) {
    const ch = text.charCodeAt(p)
    if (ch === 0x22) {
      p++
      while (p < len) {
        const sc = text.charCodeAt(p)
        if (sc === 0x22) {
          p++
          break
        }
        if (sc === 0x5c) {
          p += 2
          continue
        }
        if (sc === 0x0a || sc === 0x0d) {
          break
        }
        p++
      }
      continue
    }
    if (ch === 0x2f && p + 1 < len) {
      const next = text.charCodeAt(p + 1)
      if (next === 0x2f) {
        const start = p
        p += 2
        while (p < len) {
          const cc = text.charCodeAt(p)
          if (cc === 0x0a || cc === 0x0d) {
            break
          }
          p++
        }
        parts ??= []
        if (offset !== start) {
          parts.push(text.slice(offset, start))
        }
        if (replaceCh !== undefined) {
          parts.push(replaceCh.repeat(p - start))
        }
        offset = p
        continue
      }
      if (next === 0x2a) {
        const start = p
        p += 2
        const safeLength = len - 1
        let closed = false
        while (p < safeLength) {
          if (text.charCodeAt(p) === 0x2a && text.charCodeAt(p + 1) === 0x2f) {
            p += 2
            closed = true
            break
          }
          p++
        }
        if (!closed && p < len) {
          p++
        }
        parts ??= []
        if (offset !== start) {
          parts.push(text.slice(offset, start))
        }
        if (replaceCh !== undefined) {
          pushReplacedBlockComment(parts, text, start, p, replaceCh)
        }
        offset = p
        continue
      }
    }
    p++
  }
  if (parts === null) {
    return text
  }
  if (offset < len) {
    parts.push(text.slice(offset))
  }
  return parts.join('')
}
