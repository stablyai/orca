// Adapted from smol-toml (BSD-3-Clause), Copyright (c) Squirrel Chat et al. See ./LICENSE.

import { skipTomlVoid, TomlCursor } from './toml-cursor'
import { parseTomlDateOrNumber, parseTomlTimeOrNumber, type TomlDate } from './toml-date'
import { throwTomlError } from './toml-error'
import { parseTomlKeyInto } from './toml-keys'
import { parseTomlNumber, parseTomlString } from './toml-primitives'

export type TomlValue = string | number | bigint | boolean | TomlDate | TomlValue[] | TomlTable

export type TomlTable = { [key: string]: TomlValue }

export type TomlValueWithoutBigInt =
  | string
  | number
  | boolean
  | TomlDate
  | TomlValueWithoutBigInt[]
  | TomlTableWithoutBigInt

export type TomlTableWithoutBigInt = { [key: string]: TomlValueWithoutBigInt }

export type TomlParseOptions = {
  integersAsBigInt?: boolean | 'asNeeded'
  unsafeKeyBehaviour?: 'allow' | 'keep' | 'drop' | 'throw'
  maxDepth?: number
}

const META_DOTTED = 0
const META_EXPLICIT = 1
const META_ARRAY = 2
const META_ARRAY_DOTTED = 3

type MetaKind = 0 | 1 | 2 | 3

class TableMeta {
  t: MetaKind
  d: boolean
  table: TomlTable | null
  tables: TomlTable[] | null
  c: Map<string, TableMeta> | null
  arr: TableMeta[] | null

  constructor(type: MetaKind, defined: boolean) {
    this.t = type
    this.d = defined
    this.table = null
    this.tables = null
    this.c = null
    this.arr = null
  }
}

function createNullTable(): TomlTable {
  const table: TomlTable = Object.create(null)
  return table
}

function getChildMap(node: TableMeta): Map<string, TableMeta> {
  if (node.c === null) {
    node.c = new Map<string, TableMeta>()
  }
  return node.c
}

function hasUnsafeKeySegment(buf: string[], len: number): boolean {
  for (let i = 0; i < len; i++) {
    const seg = buf[i]!
    if (seg === '__proto__' || seg === 'constructor') {
      return true
    }
  }
  return false
}

class TomlDocumentParser {
  readonly ctx: TomlCursor
  readonly keyBuf: string[] = []
  targetTable: TomlTable | null = null
  targetMeta: TableMeta | null = null
  targetKey = ''

  constructor(ctx: TomlCursor) {
    this.ctx = ctx
  }

  // Returns 1=ok (result in targetTable/targetMeta/targetKey), 0=redefinition error, -1=unsafe key dropped/rejected.
  peekTable(keyLen: number, table: TomlTable, meta: TableMeta, type: 0 | 1 | 2): 1 | 0 | -1 {
    let t = table
    let m = meta
    let k = ''
    let hasOwn = false
    let state: TableMeta | undefined
    const buf = this.keyBuf
    const uk = this.ctx.uk
    if (uk !== 0 && hasUnsafeKeySegment(buf, keyLen)) {
      return -1
    }

    for (let i = 0; i < keyLen; i++) {
      if (i > 0) {
        state = m.c?.get(k)
        if (!state) {
          return 0
        }
        if (type === META_DOTTED && (state.t === META_EXPLICIT || state.t === META_ARRAY)) {
          return 0
        }
        if (state.t === META_ARRAY) {
          const arr = state.tables
          const metas = state.arr
          if (!arr || !metas || arr.length === 0) {
            return 0
          }
          const lastIdx = arr.length - 1
          t = arr[lastIdx]!
          m = metas[lastIdx]!
        } else {
          if (!hasOwn) {
            const next = createNullTable()
            t[k] = next
            state.table = next
            t = next
          } else if (state.table !== null) {
            t = state.table
          } else {
            return 0
          }
          m = state
        }
      }

      k = buf[i]!
      hasOwn = Object.hasOwn(t, k)
      if (hasOwn) {
        const existing = m.c?.get(k)
        // Own key absent from metadata is a defined leaf value (scalar/array/inline table).
        if (existing === undefined || (existing.t === META_DOTTED && existing.d)) {
          return 0
        }
      } else {
        if (i === keyLen - 1 && type === META_DOTTED) {
          this.targetTable = t
          this.targetMeta = null
          this.targetKey = k
          return 1
        }
        const nextType: MetaKind = i < keyLen - 1 && type === META_ARRAY ? META_ARRAY_DOTTED : type
        getChildMap(m).set(k, new TableMeta(nextType, false))
      }
    }

    state = m.c?.get(k)
    if (
      !state ||
      (state.t !== type && !(type === META_EXPLICIT && state.t === META_ARRAY_DOTTED))
    ) {
      return 0
    }
    if (type === META_ARRAY) {
      let arr = state.tables
      let metas = state.arr
      if (!state.d || !arr || !metas) {
        state.d = true
        arr = []
        metas = []
        t[k] = arr
        state.tables = arr
        state.arr = metas
      }
      const elem = createNullTable()
      arr.push(elem)
      t = elem
      const elemMeta = new TableMeta(META_EXPLICIT, false)
      elemMeta.table = elem
      metas.push(elemMeta)
      state = elemMeta
    }
    if (state.d) {
      return 0
    }
    state.d = true
    if (type === META_EXPLICIT) {
      if (hasOwn) {
        if (state.table === null) {
          return 0
        }
        t = state.table
      } else {
        const next = createNullTable()
        t[k] = next
        state.table = next
        t = next
      }
    } else if (type === META_DOTTED && hasOwn) {
      return 0
    }
    this.targetTable = t
    this.targetMeta = state
    this.targetKey = k
    return 1
  }

  private validateTablePeek(status: 0 | -1, ptr: number): void {
    if (status === 0 || this.ctx.uk === 2) {
      throwTomlError(
        status === 0
          ? 'trying to redefine an already defined table or value'
          : 'document contains an unsafe property',
        this.ctx.s,
        ptr
      )
    }
  }

  private parseArray(): TomlValue[] {
    const ctx = this.ctx
    const s = ctx.s
    const startPtr = ctx.p++
    const res: TomlValue[] = []
    while (ctx.p < ctx.len) {
      skipTomlVoid(ctx)
      if (s.charCodeAt(ctx.p) === 0x5d) {
        ctx.p++
        return res
      }
      res.push(this.extractValue(0x5d))
      skipTomlVoid(ctx)
      const c = s.charCodeAt(ctx.p++)
      if (c === 0x5d) {
        return res
      }
      if (c !== 0x2c) {
        throwTomlError('expected comma or end of structure', s, ctx.p - 1)
      }
    }
    throwTomlError('unfinished array', s, startPtr)
  }

  private parseInlineTable(): TomlTable {
    const ctx = this.ctx
    const s = ctx.s
    const startPtr = ctx.p++
    const res = createNullTable()
    let seen: Set<object> | null = null
    const uk = ctx.uk

    while (ctx.p < ctx.len) {
      skipTomlVoid(ctx)
      if (s.charCodeAt(ctx.p) === 0x7d) {
        ctx.p++
        return res
      }
      const errPtr = ctx.p
      const keyLen = parseTomlKeyInto(ctx, this.keyBuf, 0x3d)
      let t: TomlTable | null = res
      let nextChild: TomlTable | null = null
      let k = ''
      let hasOwn = false
      if (uk !== 0 && hasUnsafeKeySegment(this.keyBuf, keyLen)) {
        if (uk === 2) {
          throwTomlError('document contains an unsafe property', s, errPtr)
        }
        t = null
      } else {
        for (let i = 0; i < keyLen; i++) {
          if (i > 0) {
            if (hasOwn && nextChild !== null) {
              t = nextChild
            } else {
              const created = createNullTable()
              t![k] = created
              t = created
            }
          }
          k = this.keyBuf[i]!
          hasOwn = Object.hasOwn(t!, k)
          nextChild = null
          if (hasOwn) {
            const cur: TomlValue | undefined = t![k]
            if (
              cur === undefined ||
              typeof cur !== 'object' ||
              Array.isArray(cur) ||
              cur instanceof Date ||
              (seen !== null && seen.has(cur))
            ) {
              throwTomlError('trying to redefine an already defined value', s, errPtr)
            }
            nextChild = cur
          }
        }
      }
      if (hasOwn && t !== null) {
        throwTomlError('trying to redefine an already defined value', s, errPtr)
      }
      skipTomlVoid(ctx, true, true)
      const value = this.extractValue(0x7d)
      if (t !== null) {
        t[k] = value
        if (typeof value === 'object') {
          if (seen === null) {
            seen = new Set<object>()
          }
          seen.add(value)
        }
      }
      skipTomlVoid(ctx)
      const next = s.charCodeAt(ctx.p++)
      if (next === 0x7d) {
        return res
      }
      if (next !== 0x2c) {
        throwTomlError('expected comma or end of structure', s, ctx.p - 1)
      }
    }
    throwTomlError('unfinished table', s, startPtr)
  }

  extractValue(endChr: number): TomlValue {
    const ctx = this.ctx
    const s = ctx.s
    const errPtr = ctx.p
    const c = s.charCodeAt(ctx.p)

    if (c === 0x5b || c === 0x7b) {
      if (!(ctx.d > 0)) {
        throwTomlError('document contains excessively nested structures. aborting.', s, ctx.p)
      }
      ctx.d--
      const value = c === 0x5b ? this.parseArray() : this.parseInlineTable()
      ctx.d++
      return value
    }
    if (c === 0x22 || c === 0x27) {
      return parseTomlString(ctx)
    }
    if (c === 0x74) {
      if (
        s.charCodeAt(ctx.p + 1) !== 0x72 ||
        s.charCodeAt(ctx.p + 2) !== 0x75 ||
        s.charCodeAt(ctx.p + 3) !== 0x65
      ) {
        throwTomlError('invalid value', s, errPtr)
      }
      ctx.p += 4
      return true
    }
    if (c === 0x66) {
      if (
        s.charCodeAt(ctx.p + 1) !== 0x61 ||
        s.charCodeAt(ctx.p + 2) !== 0x6c ||
        s.charCodeAt(ctx.p + 3) !== 0x73 ||
        s.charCodeAt(ctx.p + 4) !== 0x65
      ) {
        throwTomlError('invalid value', s, errPtr)
      }
      ctx.p += 5
      return false
    }
    if (c === 0x2b || c === 0x2d) {
      ctx.p++
      return parseTomlNumber(ctx, errPtr, s.charCodeAt(ctx.p), 0x2c - c, endChr)
    }
    if (s.charCodeAt(ctx.p + 4) === 0x2d && s.charCodeAt(ctx.p + 7) === 0x2d) {
      return parseTomlDateOrNumber(ctx, c, endChr)
    }
    if (s.charCodeAt(ctx.p + 2) === 0x3a) {
      return parseTomlTimeOrNumber(ctx, c, endChr)
    }
    return parseTomlNumber(ctx, errPtr, c, 0, endChr)
  }

  parseDocument(): TomlTable {
    const ctx = this.ctx
    const s = ctx.s
    const len = ctx.len
    const res = createNullTable()
    const rootMeta = new TableMeta(META_EXPLICIT, true)
    rootMeta.table = res
    let tbl = res
    let meta = rootMeta
    let skipping = false

    if (s.charCodeAt(0) === 0xfeff) {
      ctx.p++
    }
    skipTomlVoid(ctx)

    while (ctx.p < len) {
      if (s.charCodeAt(ctx.p) === 0x5b) {
        ctx.p++
        const isTableArray = s.charCodeAt(ctx.p) === 0x5b
        if (isTableArray) {
          ctx.p++
        }
        const errPtr = ctx.p
        skipping = false
        const keyLen = parseTomlKeyInto(ctx, this.keyBuf, 0x5d)
        if (isTableArray) {
          if (s.charCodeAt(ctx.p) !== 0x5d) {
            throwTomlError('expected end of table array declaration', s, ctx.p)
          }
          ctx.p++
        }
        const status = this.peekTable(
          keyLen,
          res,
          rootMeta,
          isTableArray ? META_ARRAY : META_EXPLICIT
        )
        if (status !== 1) {
          this.validateTablePeek(status, errPtr)
          skipping = true
        } else {
          tbl = this.targetTable!
          meta = this.targetMeta!
        }
      } else {
        const errPtr = ctx.p
        const keyLen = parseTomlKeyInto(ctx, this.keyBuf, 0x3d)
        let destTable: TomlTable | null = null
        let destKey = ''
        if (!skipping) {
          if (keyLen === 1) {
            const k = this.keyBuf[0]!
            if (Object.hasOwn(tbl, k)) {
              this.validateTablePeek(0, errPtr)
            } else if (ctx.uk !== 0 && (k === '__proto__' || k === 'constructor')) {
              this.validateTablePeek(-1, errPtr)
            } else {
              destTable = tbl
              destKey = k
            }
          } else {
            const status = this.peekTable(keyLen, tbl, meta, META_DOTTED)
            if (status !== 1) {
              this.validateTablePeek(status, errPtr)
            } else {
              destTable = this.targetTable
              destKey = this.targetKey
            }
          }
        }
        skipTomlVoid(ctx, true, true)
        const value = this.extractValue(0)
        if (destTable !== null) {
          destTable[destKey] = value
        }
      }
      skipTomlVoid(ctx, true)
      if (ctx.p < len) {
        const eol = s.charCodeAt(ctx.p)
        if (eol !== 0x0a && (eol !== 0x0d || s.charCodeAt(ctx.p + 1) !== 0x0a)) {
          throwTomlError('each key-value declaration must be followed by an end-of-line', s, ctx.p)
        }
      }
      skipTomlVoid(ctx)
    }

    return res
  }
}

export function parseToml(
  toml: string,
  options: TomlParseOptions & { integersAsBigInt: true | 'asNeeded' }
): TomlTable
export function parseToml(toml: string, options?: TomlParseOptions): TomlTableWithoutBigInt
export function parseToml(toml: string, options?: TomlParseOptions): TomlTable {
  const rawMaxDepth = options?.maxDepth ?? 1000
  const maxDepth =
    rawMaxDepth === Number.POSITIVE_INFINITY
      ? Number.POSITIVE_INFINITY
      : Number.isFinite(rawMaxDepth) && rawMaxDepth > 0
        ? Math.floor(rawMaxDepth)
        : 0
  const biOpt = options?.integersAsBigInt
  const bigIntMode: 0 | 1 | 2 = biOpt === true ? 1 : biOpt === 'asNeeded' ? 2 : 0
  const ukOpt = options?.unsafeKeyBehaviour
  const unsafeKeyMode: 0 | 1 | 2 = ukOpt === 'throw' ? 2 : ukOpt === 'drop' ? 1 : 0
  const ctx = new TomlCursor(toml, maxDepth, bigIntMode, unsafeKeyMode)
  return new TomlDocumentParser(ctx).parseDocument()
}
