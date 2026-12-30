import { parse } from '../jsonc/jsonc'
import { describe, expect, it } from 'vitest'
import { editJsoncPath } from './jsonc-edit'

const BOM = String.fromCharCode(0xfeff)

describe('editJsoncPath', () => {
  it('removes array elements from minified and inline arrays without stray tokens', () => {
    const pair = '[{"a":1},{"b":2}]'
    expect(editJsoncPath(pair, [1], undefined)).toBe('[{"a":1}]')
    expect(editJsoncPath(pair, [0], undefined)).toBe('[{"b":2}]')
    expect(editJsoncPath('[{"a":1}]', [0], undefined)).toBe('[]')
    expect(editJsoncPath('[{"a":1},{"b":2},{"c":3}]', [1], undefined)).toBe('[{"a":1},{"c":3}]')

    const nested =
      '{"bindings":[{"context":"Chat","bindings":{"ctrl+a":"user:action"}},{"context":"Chat","bindings":{"ctrl+alt+g":"command:orca-agent-view"}}]}'
    const removed = editJsoncPath(nested, ['bindings', 1], undefined)
    expect(removed).toBe('{"bindings":[{"context":"Chat","bindings":{"ctrl+a":"user:action"}}]}')
    expect(JSON.parse(removed)).toEqual({
      bindings: [{ context: 'Chat', bindings: { 'ctrl+a': 'user:action' } }]
    })
  })

  it('removes a sole trailing-comma property cleanly and treats empty or negative-index deletes as no-ops', () => {
    expect(editJsoncPath('{"hooks":{"Stop":[],}}', ['hooks', 'Stop'], undefined)).toBe(
      '{"hooks":{}}'
    )
    expect(
      editJsoncPath('{\n  "hooks": {\n    "Stop": [],\n  }\n}\n', ['hooks', 'Stop'], undefined)
    ).toBe('{\n  "hooks": {\n  }\n}\n')
    expect(editJsoncPath('', ['a'], undefined)).toBe('')
    expect(editJsoncPath(BOM, ['a'], undefined)).toBe(BOM)
    expect(editJsoncPath('{"a":[1,2]}', ['a', -1], undefined)).toBe('{"a":[1,2]}')
    expect(editJsoncPath('{"a":1', ['a'], 2)).toBe('{"a":1')
    expect(editJsoncPath('/* unterminated', ['a'], 1)).toBe('/* unterminated')
  })

  it('preserves UTF-8 BOM, comments, duplicate-key last-wins semantics, and minified single-line inserts', () => {
    const bomEmpty = editJsoncPath(BOM, ['a'], 1)
    expect(bomEmpty).toBe(`${BOM}{\n  "a": 1\n}`)
    expect(JSON.parse(bomEmpty.slice(1))).toEqual({ a: 1 })

    const bomMinified = `${BOM}{"a":1}`
    const bomInserted = editJsoncPath(bomMinified, ['b'], 2)
    expect(bomInserted).toBe(`${BOM}{"a":1,"b": 2}`)
    expect(editJsoncPath(bomInserted, ['b'], undefined)).toBe(bomMinified)

    const dupes = '{"a":{"x":1},"a":{"x":2,"y":3}}'
    expect(editJsoncPath(dupes, ['a', 'x'], 99)).toBe('{"a":{"x":1},"a":{"x":99,"y":3}}')
    expect(editJsoncPath(dupes, ['a', 'x'], undefined)).toBe('{"a":{"x":1},"a":{"y":3}}')
    expect(editJsoncPath('{ }', ['a'], 1)).toBe('{\n  "a": 1\n}')

    const commented = '{\n  // keep header\n  "items": [\n    // keep item\n    1,\n    2\n  ]\n}\n'
    const withoutLast = editJsoncPath(commented, ['items', 1], undefined)
    expect(withoutLast).toContain('// keep header')
    expect(withoutLast).toContain('// keep item')
    expect(parse(withoutLast)).toEqual({ items: [1] })

    const bareCrComment = '[1 // keep\r,2]'
    const bareCrRemoved = editJsoncPath(bareCrComment, [0], undefined)
    expect(bareCrRemoved).toBe('[// keep\r2]')
    expect(parse(bareCrRemoved)).toEqual([2])
  })
})
