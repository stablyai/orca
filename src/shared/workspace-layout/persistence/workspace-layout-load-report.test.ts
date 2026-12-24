import { describe, expect, it } from 'vitest'
import { sameJson, sameJsonExcluding, stableJson } from './workspace-layout-load-report'

function withOwnProto(
  entries: Record<string, unknown>,
  protoValue: unknown
): Record<string, unknown> {
  const obj: Record<string, unknown> = Object.create(null)
  for (const [key, value] of Object.entries(entries)) {
    obj[key] = value
  }
  obj['__proto__'] = protoValue
  return obj
}

function omitKeys(
  record: Record<string, unknown>,
  excluded: ReadonlySet<string>
): Record<string, unknown> {
  const kept: Record<string, unknown> = Object.create(null)
  for (const key of Object.keys(record)) {
    if (!excluded.has(key)) {
      kept[key] = record[key]
    }
  }
  return kept
}

describe('sameJson / sameJsonExcluding vs stableJson invariant', () => {
  it('matches stableJson equality pairwise across tricky JSON-like values', () => {
    const inherited = Object.assign(Object.create({ inherited: 1 }), { a: 1 })
    const sparse: unknown[] = []
    sparse[1] = 'x'

    const values: unknown[] = [
      undefined,
      null,
      true,
      false,
      0,
      -0,
      1,
      '',
      '0',
      '1',
      [],
      [null],
      [undefined],
      [null, 'x'],
      [undefined, 'x'],
      sparse,
      [1, { b: 2, a: 1 }],
      [1, { a: 1, b: 2, c: undefined }],
      [1, { a: 1, b: 3 }],
      {},
      { a: undefined },
      Object.create(null),
      { a: 1 },
      { a: 1, b: undefined },
      inherited,
      { a: 1, b: 2 },
      { b: 2, a: 1 },
      { a: 1, b: null },
      { a: 1, b: { y: [1, undefined, { k: 'v' }], x: true } },
      { b: { x: true, y: [1, null, { k: 'v', extra: undefined }] }, a: 1 },
      { b: { x: true, y: [1, null, { k: 'w' }] }, a: 1 },
      JSON.parse('{"__proto__":1,"a":2}'),
      JSON.parse('{"a":2,"__proto__":1}'),
      JSON.parse('{"__proto__":2,"a":2}'),
      withOwnProto({ a: 2 }, 1),
      withOwnProto({ a: 2 }, undefined),
      { a: 2 }
    ]

    for (let i = 0; i < values.length; i += 1) {
      for (let j = 0; j < values.length; j += 1) {
        const left = values[i]
        const right = values[j]
        const expected = stableJson(left) === stableJson(right)
        expect(sameJson(left, right), `pair (${i}, ${j})`).toBe(expected)
      }
    }
  })

  it('sameJsonExcluding matches stableJson with excluded top-level keys omitted', () => {
    const excluded = new Set(['panes', 'ephemeral'])
    const objects: Record<string, unknown>[] = [
      { id: 'w1', tabs: [{ id: 't1', b: 2, a: 1 }], panes: { p1: 'live' } },
      { tabs: [{ a: 1, b: 2, id: 't1', extra: undefined }], id: 'w1', panes: { p1: 'changed' } },
      { id: 'w1', tabs: [{ id: 't1', a: 1, b: 2 }], ephemeral: 123, panes: undefined },
      { id: 'w1', tabs: [{ id: 't1', a: 1, b: 999 }], panes: { p1: 'live' } },
      { id: 'w1', tabs: [{ id: 't1', panes: 1, ephemeral: 'a' }], panes: 'ignored-1' },
      { id: 'w1', tabs: [{ id: 't1', panes: 2, ephemeral: 'a' }], panes: 'ignored-2' },
      { id: 'w2', tabs: [{ id: 't1', a: 1, b: 2 }], panes: { p1: 'live' } },
      withOwnProto({ id: 'w1', panes: 1 }, 'p'),
      withOwnProto({ id: 'w1', panes: 2 }, 'p'),
      withOwnProto({ id: 'w1', panes: 2 }, 'q')
    ]

    for (let i = 0; i < objects.length; i += 1) {
      for (let j = 0; j < objects.length; j += 1) {
        const left = objects[i]!
        const right = objects[j]!
        const expected =
          stableJson(omitKeys(left, excluded)) === stableJson(omitKeys(right, excluded))
        expect(sameJsonExcluding(left, right, excluded), `pair (${i}, ${j})`).toBe(expected)
      }
    }
  })
})
