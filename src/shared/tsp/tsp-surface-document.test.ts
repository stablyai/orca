import { describe, expect, it, vi } from 'vitest'
import type { TspViewCommand } from './tsp-document-contract'
import { TspSurfaceDocument } from './tsp-surface-document'
import { TSP_MAX_DEPTH } from './tsp-tree-ops'

const SF = 's1'

/** A surface with `main` and `dock` regions and a text node `t` in main. */
function seeded(): TspSurfaceDocument {
  const doc = new TspSurfaceDocument(SF, 0)
  const result = doc.applyFrame(
    [
      [
        'add',
        'main',
        SF,
        null,
        { id: 'main', k: 'col', c: [{ id: 't', k: 'text', p: { text: 'hi' } }] }
      ],
      ['add', 'dock', SF, null, { id: 'dock', k: 'col' }],
      ['add', 'layer', SF, null, { id: 'layer', k: 'col' }]
    ],
    5
  )
  expect(result).toEqual({ ok: true })
  return doc
}

function text(doc: TspSurfaceDocument, id = 't'): unknown {
  return doc.getNode(id)?.props.text
}

describe('TspSurfaceDocument ops', () => {
  it('starts with only the implicit root', () => {
    const doc = new TspSurfaceDocument(SF, 1)
    expect(doc.getNode(SF)).toEqual({
      id: SF,
      kind: 'col',
      props: {},
      children: [],
      parent: null,
      settled: false,
      receivedAt: 1,
      ageOrigins: {}
    })
    expect(doc.getRegionId('main')).toBeUndefined()
  })

  it('adds subtrees, dropping null props, and finds regions', () => {
    const doc = seeded()
    expect(doc.getRegionId('main')).toBe('main')
    expect(doc.getNode(SF)?.children).toEqual(['main', 'dock', 'layer'])
    expect(doc.getNode('t')).toMatchObject({ parent: 'main', receivedAt: 5 })
    doc.applyFrame([['add', 'n', 'main', 't', { id: 'n', k: 'badge', p: { a: 1, b: null } }]], 6)
    expect(doc.getNode('main')?.children).toEqual(['n', 't'])
    expect(doc.getNode('n')?.props).toEqual({ a: 1 })
  })

  it('merges set props shallowly, null deleting', () => {
    const doc = seeded()
    doc.applyFrame([['set', 't', { tone: 'error', text: null }]], 9)
    expect(doc.getNode('t')?.props).toEqual({ tone: 'error' })
    expect(doc.getNode('t')?.receivedAt).toBe(9)
  })

  it('keeps an age counting from when it was written while other props change', () => {
    const doc = seeded()
    const agent = { id: 'a', k: 'agent', p: { age: 500, stats: { age: 100 }, name: 'x' } }
    doc.applyFrame([['add', 'a', 'main', null, agent]], 10)
    expect(doc.getNode('a')?.ageOrigins).toEqual({ age: 10, stats: 10 })
    doc.applyFrame([['set', 'a', { name: 'y', tool: { name: 'bash' } }]], 20)
    expect(doc.getNode('a')?.ageOrigins).toEqual({ age: 10, stats: 10 })
    doc.applyFrame([['set', 'a', { stats: { age: 0 }, tool: { name: 'bash', age: 5 } }]], 30)
    expect(doc.getNode('a')?.ageOrigins).toEqual({ age: 10, stats: 30, tool: 30 })
  })

  it('appends, replaces and splices text in UTF-16 units', () => {
    const doc = seeded()
    doc.applyFrame([['text', 't', 'append', ' there']], 6)
    expect(text(doc)).toBe('hi there')
    doc.applyFrame([['splice', 't', 2, 6, '!']], 6)
    expect(text(doc)).toBe('hi!')
    doc.applyFrame([['text', 't', 'replace', 'a😀b']], 6)
    doc.applyFrame([['splice', 't', 1, 2, 'x']], 6)
    expect(text(doc)).toBe('axb')
  })

  it('rejects a splice that splits a surrogate pair or runs past the end', () => {
    const doc = seeded()
    doc.applyFrame([['text', 't', 'replace', 'a😀b']], 6)
    expect(doc.applyFrame([['splice', 't', 2, 0, 'x']], 6)).toMatchObject({ ok: false, op: 0 })
    expect(doc.applyFrame([['splice', 't', 3, 5, '']], 6)).toMatchObject({ ok: false, op: 0 })
    expect(text(doc)).toBe('a😀b')
  })

  it('moves nodes and refuses cycles', () => {
    const doc = seeded()
    doc.applyFrame([['add', 'g', 'main', null, { id: 'g', k: 'col' }]], 6)
    doc.applyFrame([['move', 't', 'g', null]], 6)
    expect(doc.getNode('g')?.children).toEqual(['t'])
    expect(doc.getNode('main')?.children).toEqual(['g'])
    expect(doc.getNode('t')?.parent).toBe('g')
    expect(doc.applyFrame([['move', 'g', 't', null]], 6)).toEqual({
      ok: false,
      op: 0,
      error: 'cannot move g into its own subtree'
    })
  })

  it('deletes subtrees and clears focus inside them', () => {
    const doc = seeded()
    doc.applyFrame([['focus', 't']], 6)
    doc.applyFrame([['del', 'main']], 6)
    expect(doc.getNode('t')).toBeUndefined()
    expect(doc.getNode(SF)?.children).toEqual(['dock', 'layer'])
    expect(doc.getFocusId()).toBeNull()
    expect(doc.applyFrame([['del', SF]], 6)).toMatchObject({ ok: false })
  })

  it('settles, suspends and resumes', () => {
    const doc = seeded()
    doc.applyFrame([['settle', 't'], ['suspend']], 6)
    expect(doc.getNode('t')?.settled).toBe(true)
    expect(doc.suspended).toBe(true)
    doc.applyFrame([['resume']], 6)
    expect(doc.suspended).toBe(false)
  })

  it('emits reveal and scroll commands after the frame', () => {
    const doc = seeded()
    const commands: TspViewCommand[] = []
    doc.subscribeCommands((command) => commands.push(command))
    doc.applyFrame(
      [
        ['reveal', 't', 'end'],
        ['scroll', 'main', 'page-up']
      ],
      6
    )
    expect(commands).toEqual([
      { type: 'reveal', id: 't', where: 'end' },
      { type: 'scroll', id: 'main', by: 'page-up' }
    ])
  })

  it('holds commands until a view subscribes: the latest reveal and the last scrolls, in order', () => {
    const doc = seeded()
    const scrolls: unknown[] = Array.from({ length: 20 }, () => ['scroll', 'main', 'line-down'])
    doc.applyFrame([['reveal', 't', 'start'], ['scroll', 'main', 'page-up'], ...scrolls], 6)
    doc.applyFrame([['reveal', 't', 'end']], 7)
    const commands: TspViewCommand[] = []
    const unsubscribe = doc.subscribeCommands((command) => commands.push(command))
    expect(commands).toEqual([
      ...Array.from({ length: 16 }, () => ({ type: 'scroll', id: 'main', by: 'line-down' })),
      { type: 'reveal', id: 't', where: 'end' }
    ])
    unsubscribe()
    const later: TspViewCommand[] = []
    doc.subscribeCommands((command) => later.push(command))
    expect(later).toEqual([])
  })

  it('drops held commands whose target was removed before a view subscribed', () => {
    const doc = seeded()
    doc.applyFrame(
      [
        ['reveal', 't', 'end'],
        ['scroll', 'dock', 'line-down'],
        ['scroll', 'main', 'end']
      ],
      6
    )
    doc.applyFrame([['del', 't']], 7)
    doc.closeLiveRegions()
    const commands: TspViewCommand[] = []
    doc.subscribeCommands((command) => commands.push(command))
    expect(commands).toEqual([{ type: 'scroll', id: 'main', by: 'end' }])
  })

  it('ignores unknown ops', () => {
    expect(seeded().applyFrame([['sparkle', 't']], 6)).toEqual({ ok: true })
  })

  it('enforces the depth limit', () => {
    const doc = seeded()
    let node: Record<string, unknown> = { id: 'leaf', k: 'col' }
    for (let i = 0; i < TSP_MAX_DEPTH; i++) {
      node = { id: `d${i}`, k: 'col', c: [node] }
    }
    expect(doc.applyFrame([['add', node.id, 'main', null, node]], 6)).toMatchObject({ ok: false })
    expect(doc.nodeCount).toBe(5)
  })
})

describe('TspSurfaceDocument frames', () => {
  it('rolls back the whole frame on a rejected op and reports its index', () => {
    const doc = seeded()
    const before = doc.getNode('main')
    const result = doc.applyFrame(
      [
        ['add', 'x', 'main', null, { id: 'x', k: 'text' }],
        ['text', 't', 'append', '!'],
        ['set', 'missing', {}],
        ['focus', 't']
      ],
      6
    )
    expect(result).toEqual({ ok: false, op: 2, error: 'unknown id missing' })
    expect(doc.getNode('x')).toBeUndefined()
    expect(doc.getNode('main')).toBe(before)
    expect(text(doc)).toBe('hi')
    expect(doc.getFocusId()).toBeNull()
  })

  it('rejects duplicate ids, mismatched node ids and malformed ops', () => {
    const doc = seeded()
    expect(doc.applyFrame([['add', 't', 'main', null, { id: 't', k: 'text' }]], 6)).toMatchObject({
      error: 'duplicate id t'
    })
    expect(doc.applyFrame([['add', 'a', 'main', null, { id: 'b', k: 'text' }]], 6)).toMatchObject({
      ok: false
    })
    expect(doc.applyFrame(['oops'], 6)).toEqual({ ok: false, op: 0, error: 'malformed op' })
    expect(doc.applyFrame([['add', 'a', 'main', 'nope', { id: 'a', k: 'text' }]], 6)).toMatchObject(
      {
        error: 'before nope is not a child of main'
      }
    )
  })

  it('replaces only changed nodes and their parents, copy-on-write', () => {
    const doc = seeded()
    const root = doc.getNode(SF)
    const main = doc.getNode('main')
    const t = doc.getNode('t')
    const dock = doc.getNode('dock')
    doc.applyFrame(
      [
        ['text', 't', 'append', '!'],
        ['text', 't', 'append', '?']
      ],
      6
    )
    expect(doc.getNode('t')).not.toBe(t)
    expect(t?.props.text).toBe('hi')
    expect(doc.getNode('main')).toBe(main)
    doc.applyFrame([['add', 'n', 'main', null, { id: 'n', k: 'text' }]], 6)
    expect(doc.getNode('main')).not.toBe(main)
    expect(main?.children).toEqual(['t'])
    expect(doc.getNode(SF)).toBe(root)
    expect(doc.getNode('dock')).toBe(dock)
  })

  it('notifies each changed node once per frame, after the frame is applied', () => {
    const doc = seeded()
    const seen: unknown[] = []
    doc.subscribeNode('t', () => seen.push(text(doc)))
    const main = vi.fn()
    const dock = vi.fn()
    doc.subscribeNode('main', main)
    doc.subscribeNode('dock', dock)
    doc.applyFrame(
      [
        ['text', 't', 'append', '1'],
        ['text', 't', 'append', '2']
      ],
      6
    )
    expect(seen).toEqual(['hi12'])
    expect(main).not.toHaveBeenCalled()
    doc.applyFrame([['del', 't']], 6)
    expect(seen).toHaveLength(2)
    expect(main).toHaveBeenCalledTimes(1)
    doc.applyFrame(
      [
        ['set', 'dock', {}],
        ['set', 'nope', {}]
      ],
      6
    )
    expect(dock).not.toHaveBeenCalled()
  })

  it('notifies focus listeners only when focus changes', () => {
    const doc = seeded()
    const focus = vi.fn()
    doc.subscribeFocus(focus)
    doc.applyFrame([['focus', 't']], 6)
    doc.applyFrame([['focus', 't']], 6)
    expect(focus).toHaveBeenCalledTimes(1)
    expect(doc.getFocusId()).toBe('t')
  })

  it('closeLiveRegions drops dock, layer and focus but keeps main', () => {
    const doc = seeded()
    doc.applyFrame(
      [
        ['add', 'e', 'dock', null, { id: 'e', k: 'editor' }],
        ['focus', 'e']
      ],
      6
    )
    doc.closeLiveRegions()
    expect(doc.getNode(SF)?.children).toEqual(['main'])
    expect(doc.getNode('e')).toBeUndefined()
    expect(doc.getFocusId()).toBeNull()
    expect(text(doc)).toBe('hi')
  })

  it('dumps the tree as wire nodes', () => {
    expect(seeded().toWireNode('main')).toEqual({
      id: 'main',
      k: 'col',
      c: [{ id: 't', k: 'text', p: { text: 'hi' } }]
    })
  })
})
