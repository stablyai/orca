import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  boundedLineageRecordKeys,
  deleteLineageRecordKey,
  lineageRecordSize,
  newLineageRecord,
  registerLineageRecord,
  setLineageRecordKey
} from './lineage-record-census'

/** A record whose native key preparation (for…in, Object.keys) is counted. */
function counted(keys: number) {
  const target: Record<string, true> = {}
  for (let i = 0; i < keys; i++) {
    target[`k${i}`] = true
  }
  const calls = { ownKeys: 0 }
  const record = new Proxy(target, {
    ownKeys(t) {
      calls.ownKeys++
      return Reflect.ownKeys(t)
    }
  })
  return { record, calls }
}

describe('lineage record census', () => {
  it('tracks set and delete without reading the record', () => {
    const { record, calls } = counted(3)
    registerLineageRecord(record)
    calls.ownKeys = 0
    setLineageRecordKey(record, 'k0', true)
    setLineageRecordKey(record, 'new', true)
    deleteLineageRecordKey(record, 'k1')
    deleteLineageRecordKey(record, 'absent')
    expect(lineageRecordSize(record)).toBe(3)
    expect(calls.ownKeys).toBe(0)
  })

  it('refuses a record over the limit with no enumeration, and lists one at the limit', () => {
    const over = counted(11)
    registerLineageRecord(over.record)
    over.calls.ownKeys = 0
    expect(boundedLineageRecordKeys(over.record, 10)).toBeUndefined()
    expect(over.calls.ownKeys).toBe(0)
    const at = counted(10)
    registerLineageRecord(at.record)
    expect(boundedLineageRecordKeys(at.record, 10)).toHaveLength(10)
  })

  it('counts an unregistered record once, then tracks it', () => {
    const { record, calls } = counted(5)
    expect(lineageRecordSize(record)).toBe(5)
    setLineageRecordKey(record, 'more', true)
    expect(lineageRecordSize(record)).toBe(6)
    expect(calls.ownKeys).toBe(1)
  })

  it('corrects itself after a write that bypassed it', () => {
    const record = newLineageRecord<true>()
    for (let i = 0; i < 12; i++) {
      record[`bypass${i}`] = true
    }
    expect(boundedLineageRecordKeys(record, 10)).toBeUndefined()
    expect(lineageRecordSize(record)).toBeGreaterThan(10)
    for (let i = 0; i < 12; i++) {
      deleteLineageRecordKey(record, `bypass${i}`)
    }
    expect(boundedLineageRecordKeys(record, 10)).toEqual([])
  })
})

// The counts are exact only while every write to these four records goes through the census.
describe('no direct writes to the Store lineage records', () => {
  const FIELDS =
    '(?:worktreeLineageById|workspaceLineageByChildKey|crossStoreLineageByChildKey|workspaceLineageUncertaintyByChild)'
  const direct = [
    new RegExp(`\\bdelete\\s+[\\w.!?]*\\b${FIELDS}(?:\\?\\.|!)?\\[`),
    new RegExp(`\\b${FIELDS}(?:\\?\\.|!)?\\[[^\\]\\n]+\\]\\s*(?:=(?!=)|\\?\\?=)`)
  ]
  const roots = [
    'src/main/persistence',
    'src/main/orca-profiles',
    'src/main/runtime',
    'src/main/wsl',
    'src/shared'
  ]
  const sources = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        return entry.name === 'node_modules' || entry.name.startsWith('__') ? [] : sources(path)
      }
      return entry.name.endsWith('.ts') && !/\.test\.ts$|fixture/.test(entry.name) ? [path] : []
    })

  it('finds none in main or shared sources', () => {
    const offenders: string[] = []
    for (const root of roots) {
      for (const file of sources(join(process.cwd(), root))) {
        const text = readFileSync(file, 'utf8')
        if (!/LineageById|LineageByChildKey|UncertaintyByChild/.test(text)) {
          continue
        }
        text.split('\n').forEach((line, index) => {
          if (direct.some((pattern) => pattern.test(line))) {
            offenders.push(`${relative(process.cwd(), file)}:${index + 1}: ${line.trim()}`)
          }
        })
      }
    }
    expect(offenders).toEqual([])
  })
})
