import { sha256 } from '@noble/hashes/sha2'
import { bytesToHex } from '@noble/hashes/utils'
import { describe, expect, it, vi } from 'vitest'
import { TspHostSession, type TspHostSessionOptions } from './tsp-host-session'

const HELLO = JSON.stringify({
  q: 'hello',
  v: [1],
  app: 'omp',
  ver: '19.8.2',
  features: ['edit', 'send']
})

function setup(overrides: Partial<TspHostSessionOptions> = {}) {
  const written: string[] = []
  const session = new TspHostSession({
    write: (data) => written.push(data),
    kinds: ['col', 'text'],
    features: ['blobs', 'settle'],
    term: { name: 'orca', version: '1.2.3' },
    getHelloContext: () => ({
      cols: 120,
      cell: { w: 8, h: 17 },
      dark: true,
      reduceMotion: false,
      hour12: false
    }),
    replyEncoding: 'apc',
    now: () => 1000,
    ...overrides
  })
  /** Messages written since the last call, decoded. */
  const take = (): unknown[] =>
    written.splice(0).map((data) => {
      const prefix = data.slice(0, 7)
      if ((prefix !== '\x1b_tsp;r' && prefix !== '\x1b_tsp;e') || !data.endsWith('\x1b\\')) {
        throw new Error(`unexpected write ${JSON.stringify(data)}`)
      }
      return { [prefix[6]]: JSON.parse(data.slice(8, -2)) }
    })
  const send = (verb: string, body: unknown, params = ''): boolean =>
    session.handleApc(
      `sp;${verb};${params}${typeof body === 'string' ? body : JSON.stringify(body)}`
    )
  return { session, written, take, send }
}

/** A session with hello answered and surface `s1` open with a main region. */
function opened() {
  const harness = setup()
  harness.send('q', HELLO)
  harness.send('o', { id: 's1', mode: 'inline', role: 'omp.session' })
  harness.send('f', {
    sf: 's1',
    s: 1,
    ops: [['add', 'main', 's1', null, { id: 'main', k: 'col' }]]
  })
  harness.take()
  return harness
}

describe('TspHostSession handshake', () => {
  it('lets non-TSP APCs fall through', () => {
    expect(setup().session.handleApc('Gf=100;AAAA')).toBe(false)
  })

  it('answers hello synchronously with the advertised capabilities', () => {
    const { send, take, session } = setup()
    expect(send('q', HELLO)).toBe(true)
    expect(take()).toEqual([
      {
        r: {
          r: 'hello',
          v: 1,
          term: 'orca',
          ver: '1.2.3',
          kinds: ['col', 'text'],
          features: ['blobs', 'settle'],
          apc: 65536,
          credits: 2,
          cols: 120,
          cell: { w: 8, h: 17 },
          dark: true,
          reduceMotion: false,
          hour12: false
        }
      }
    ])
    expect(session.getProgram()).toEqual({
      app: 'omp',
      version: '19.8.2',
      features: ['edit', 'send']
    })
  })

  it('does not answer a hello without version 1, nor unknown queries', () => {
    const { send, written } = setup()
    send('q', { q: 'hello', v: [2], app: 'x' })
    send('q', { q: 'live-offer', call: 'c' })
    send('q', 'not json')
    expect(written).toEqual([])
  })

  it('replies in the OSC 877 form for ConPTY', () => {
    const { send, written } = setup({ replyEncoding: 'osc877' })
    send('q', HELLO)
    expect(written[0].startsWith('\x1b]877;tsp;r;{"r":"hello"')).toBe(true)
  })
})

describe('TspHostSession surfaces', () => {
  it('opens surfaces, applies frames and acks each one', () => {
    const { send, take, session } = setup()
    const surfaces = vi.fn()
    session.subscribeSurfaces(surfaces)
    send('q', HELLO)
    take()
    send('o', { id: 's1', mode: 'inline', title: 'omp', role: 'omp.session' })
    expect(session.getSurfaces()).toEqual([
      {
        id: 's1',
        mode: 'inline',
        title: 'omp',
        role: 'omp.session',
        closed: false,
        suspended: false
      }
    ])
    expect(session.hasLiveSurface()).toBe(true)
    expect(surfaces).toHaveBeenCalledTimes(1)
    send('f', { sf: 's1', s: 4, ops: [['add', 'main', 's1', null, { id: 'main', k: 'col' }]] })
    expect(take()).toEqual([{ e: { ev: 'ack', sf: 's1', s: 4 } }])
    expect(session.getDocument('s1')?.getRegionId('main')).toBe('main')
  })

  it('joins a chunked frame before applying it', () => {
    const { send, take, session } = opened()
    const body = JSON.stringify({
      sf: 's1',
      s: 2,
      ops: [['add', 'n', 'main', null, { id: 'n', k: 'text' }]]
    })
    send('f', body.slice(0, 10), 'c=k1;m=1;')
    expect(take()).toEqual([])
    send('f', body.slice(10), 'c=k1;')
    expect(take()).toEqual([{ e: { ev: 'ack', sf: 's1', s: 2 } }])
    expect(session.getDocument('s1')?.getNode('n')).toBeDefined()
  })

  it('answers a frame for an unknown surface so the program reopens it', () => {
    const { send, take } = opened()
    send('f', { sf: 'gone', s: 7, ops: [] })
    expect(take()).toEqual([{ e: { ev: 'error', sf: 'gone', msg: 'unknown surface gone' } }])
  })

  it('reports a rejected op with its index, acks, and asks for a resync', () => {
    const { send, take, session } = opened()
    send('f', {
      sf: 's1',
      s: 2,
      ops: [
        ['add', 'a', 'main', null, { id: 'a', k: 'text' }],
        ['del', 'zz']
      ]
    })
    expect(take()).toEqual([
      { e: { ev: 'error', sf: 's1', s: 2, op: 1, msg: 'unknown id zz' } },
      { e: { ev: 'ack', sf: 's1', s: 2 } },
      { e: { ev: 'error', msg: 'frame 2 of s1 rejected' } }
    ])
    expect(session.getDocument('s1')?.getNode('a')).toBeUndefined()
  })

  it('reports malformed bodies without a surface', () => {
    const { send, take } = opened()
    send('f', '{"sf":')
    send('f', { sf: 's1', s: 3, ops: {} })
    expect(take()).toEqual([
      { e: { ev: 'error', msg: expect.stringMatching(/^malformed f body: /) } },
      { e: { ev: 'error', msg: 'malformed f body: ops is not an array' } }
    ])
  })

  it('close with keep drops the live regions and stops events', () => {
    const { send, take, session } = opened()
    send('f', { sf: 's1', s: 2, ops: [['add', 'dock', 's1', null, { id: 'dock', k: 'col' }]] })
    take()
    send('x', { id: 's1' })
    expect(session.getSurfaces()[0]).toMatchObject({ id: 's1', closed: true })
    expect(session.hasLiveSurface()).toBe(false)
    expect(session.getDocument('s1')?.getRegionId('dock')).toBeUndefined()
    expect(session.getDocument('s1')?.getRegionId('main')).toBe('main')
    session.dispatch('s1', { ev: 'focus', id: 'main' })
    session.reportTheme(false)
    expect(take()).toEqual([])
  })

  it('keeps one live surface per mode; inline discards screen; screen covers inline', () => {
    const { send, session } = opened()
    send('o', { id: 'p1', mode: 'screen', role: 'page' })
    expect(session.getSurfaces().map((s) => [s.id, s.closed])).toEqual([
      ['s1', false],
      ['p1', false]
    ])
    send('o', { id: 's2', mode: 'inline' })
    expect(session.getSurfaces().map((s) => [s.id, s.closed])).toEqual([
      ['s1', true],
      ['s2', false]
    ])
    send('x', { id: 's2', keep: false })
    expect(session.getSurfaces().map((s) => s.id)).toEqual(['s1'])
  })

  it('adopts a closed inline surface, or reports it gone', () => {
    const { send, take, session } = opened()
    send('x', { id: 's1', keep: true })
    send('o', { id: 's1', mode: 'inline', adopt: true })
    expect(session.getSurfaces()[0]).toMatchObject({ id: 's1', closed: false })
    send('o', { id: 'zz', mode: 'inline', adopt: true })
    expect(take()).toEqual([{ e: { ev: 'gone', ids: ['zz'] } }])
  })

  it('adopts like a new inline open: the live inline closes, a screen goes, listen and title apply', () => {
    const { send, take, session } = setup()
    send('q', HELLO)
    send('o', { id: 'a', mode: 'inline', listen: false })
    send('x', { id: 'a', keep: true })
    send('o', { id: 'b', title: 'second' })
    send('o', { id: 'p', mode: 'screen' })
    send('o', { id: 'a', adopt: true, title: 'back' })
    expect(session.getSurfaces().map((s) => [s.id, s.mode, s.closed, s.title])).toEqual([
      ['b', 'inline', true, 'second'],
      ['a', 'inline', false, 'back']
    ])
    take()
    session.dispatch('a', { ev: 'focus', id: 'a' })
    session.reportVisible(true)
    expect(take()).toEqual([
      { e: { ev: 'focus', id: 'a', sf: 'a' } },
      { e: { ev: 'visible', sf: 'a', visible: true } }
    ])
    send('o', { id: 'a', adopt: true })
    expect(take()).toEqual([])
  })

  it('evicts the oldest closed surfaces past the retention budget, and adopting one answers gone', () => {
    const { send, take, session } = opened()
    for (let i = 2; i <= 10; i++) {
      send('o', { id: `s${i}`, mode: 'inline' })
    }
    // s1 … s9 are closed; nine is one over the budget of eight.
    expect(take()).toEqual([{ e: { ev: 'gone', sf: 's1', ids: ['s1'] } }])
    expect(session.getDocument('s1')).toBeUndefined()
    expect(session.getSurfaces().map((s) => s.id)).toEqual([
      's2',
      's3',
      's4',
      's5',
      's6',
      's7',
      's8',
      's9',
      's10'
    ])
    send('o', { id: 's1', mode: 'inline', adopt: true })
    expect(take()).toEqual([{ e: { ev: 'gone', ids: ['s1'] } }])
    send('o', { id: 's2', mode: 'inline', adopt: true })
    expect(take()).toEqual([])
    expect(session.getSurfaces().at(-1)).toMatchObject({ id: 's2', closed: false })
  })

  it('evicts a listen:false surface without telling the program', () => {
    const { send, take, session } = setup()
    send('q', HELLO)
    send('o', { id: 's1', mode: 'inline', listen: false })
    for (let i = 2; i <= 10; i++) {
      send('o', { id: `s${i}`, mode: 'inline' })
    }
    expect(session.getDocument('s1')).toBeUndefined()
    expect(take().filter((message) => JSON.stringify(message).includes('"gone"'))).toEqual([])
  })

  it('evicts closed surfaces over the node budget but keeps the newest closed one', () => {
    const { send, take, session } = opened()
    const big = {
      id: 'b',
      k: 'col',
      c: Array.from({ length: 120_000 }, (_, i) => ({ id: `n${i}`, k: 'text' }))
    }
    // Frames this size go out in chunks under the APC limit.
    const sendChunked = (frame: unknown, id: string): void => {
      const body = JSON.stringify(frame)
      for (let at = 0; at < body.length; at += 200_000) {
        const last = at + 200_000 >= body.length
        send('f', body.slice(at, at + 200_000), last ? `c=${id};` : `c=${id};m=1;`)
      }
    }
    sendChunked({ sf: 's1', s: 2, ops: [['add', 'b', 'main', null, big]] }, 'a')
    send('o', { id: 's2', mode: 'inline' })
    sendChunked(
      { sf: 's2', s: 1, ops: [['add', 'main', 's2', null, { id: 'main', k: 'col', c: [big] }]] },
      'b'
    )
    expect(session.getDocument('s2')?.getNode('n0')).toBeDefined()
    take()
    send('o', { id: 's3', mode: 'inline' })
    expect(take()).toEqual([{ e: { ev: 'gone', sf: 's1', ids: ['s1'] } }])
    send('o', { id: 's4', mode: 'inline' })
    expect(take()).toEqual([])
    expect(session.getSurfaces().map((s) => s.id)).toEqual(['s2', 's3', 's4'])
  })

  it('discards an already closed surface closed again without keep', () => {
    const { send, session } = opened()
    send('x', { id: 's1', keep: true })
    send('x', { id: 's1', keep: false })
    expect(session.getSurfaces()).toEqual([])
  })

  it('rejects an unknown mode, whatever its type, with an error event', () => {
    const { send, take } = setup()
    send('o', { id: 's1', mode: { toString: null } })
    send('o', { id: 's1', mode: 'sideways' })
    expect(take()).toEqual([
      { e: { ev: 'error', msg: 'malformed o body: unknown mode' } },
      { e: { ev: 'error', msg: 'malformed o body: unknown mode' } }
    ])
  })

  it('publishes suspend in the snapshot', () => {
    const { send, session } = opened()
    send('f', { sf: 's1', s: 2, ops: [['suspend']] })
    expect(session.getSurfaces()[0].suspended).toBe(true)
  })
})

describe('TspHostSession events', () => {
  it('dispatches interaction events stamped with the surface', () => {
    const { session, take } = opened()
    session.dispatch('s1', { ev: 'action', id: 'main', act: 'copy' })
    session.dispatch('nope', { ev: 'focus', id: 'main' })
    expect(take()).toEqual([{ e: { ev: 'action', id: 'main', act: 'copy', sf: 's1' } }])
  })

  it('encodes doc comment, edit and editing events in omp’s shapes', () => {
    const { session, take, send } = opened()
    const doc = 'main/doc'
    session.dispatch('s1', { ev: 'editing', id: doc, on: true })
    session.dispatch('s1', { ev: 'change', id: doc, text: '# Plan\n' })
    session.dispatch('s1', { ev: 'comment', id: doc, quote: 'Plan', at: 2, note: 'why?' })
    session.dispatch('s1', { ev: 'comment', id: doc, comment: 'c1', note: 'edited' })
    session.dispatch('s1', { ev: 'uncomment', id: doc, comment: 'c1' })
    expect(take()).toEqual([
      { e: { ev: 'editing', id: doc, on: true, sf: 's1' } },
      { e: { ev: 'change', id: doc, text: '# Plan\n', sf: 's1' } },
      { e: { ev: 'comment', id: doc, quote: 'Plan', at: 2, note: 'why?', sf: 's1' } },
      { e: { ev: 'comment', id: doc, comment: 'c1', note: 'edited', sf: 's1' } },
      { e: { ev: 'uncomment', id: doc, comment: 'c1', sf: 's1' } }
    ])
    send('x', { id: 's1' })
    session.dispatch('s1', { ev: 'editing', id: doc, on: false })
    expect(take()).toEqual([])
  })

  it('sends `send` only when the program announced it', () => {
    const { session, send, take } = opened()
    session.dispatch('s1', { ev: 'send', id: 'main', text: 'hi' })
    expect(take()).toHaveLength(1)
    send('q', { q: 'hello', v: [1], app: 'omp' })
    take()
    session.dispatch('s1', { ev: 'send', id: 'main', text: 'hi' })
    expect(take()).toEqual([])
  })

  it('reports resize, theme, motion and visibility while listening', () => {
    const { session, take } = opened()
    session.reportResize(100, { w: 9, h: 18 }, true)
    session.reportTheme(false)
    session.reportMotion(true)
    session.reportVisible(false)
    session.requestResync('lost bytes')
    expect(take()).toEqual([
      { e: { ev: 'resize', sf: 's1', cols: 100, cell: { w: 9, h: 18 }, visible: true } },
      { e: { ev: 'theme', dark: false } },
      { e: { ev: 'motion', reduce: true } },
      { e: { ev: 'visible', sf: 's1', visible: false } },
      { e: { ev: 'error', msg: 'lost bytes' } }
    ])
  })

  it('does not report for a surface opened with listen:false', () => {
    const { send, take, session } = setup()
    send('o', { id: 'f1', mode: 'flow', listen: false })
    session.reportTheme(true)
    session.dispatch('f1', { ev: 'focus', id: 'f1' })
    expect(session.isListening()).toBe(false)
    expect(take()).toEqual([])
  })

  it('sends no acks, errors or answers for a listen:false surface, even after a listening open', () => {
    const { send, take } = opened()
    send('o', { id: 'f1', mode: 'flow', listen: false })
    send('f', { sf: 's1', s: 2, ops: [] })
    send('o', { id: 'gone', adopt: true, listen: false })
    expect(take()).toEqual([])
    send('o', { id: 's2', mode: 'inline' })
    send('f', { sf: 'f1', s: 1, ops: [['del', 'nope']] })
    send('f', { sf: 'f1', s: 2, ops: null })
    send('f', { sf: 's2', s: 1, ops: [] })
    send('f', { sf: 's2', s: 2, ops: null })
    expect(take()).toEqual([
      { e: { ev: 'ack', sf: 's2', s: 1 } },
      { e: { ev: 'error', msg: 'malformed f body: ops is not an array' } }
    ])
  })

  it('suppresses everything after reset until the next query or open', () => {
    const { session, send, take } = opened()
    session.reset()
    expect(session.getSurfaces()).toEqual([])
    expect(session.getProgram()).toBeNull()
    send('f', { sf: 's1', s: 9, ops: [] })
    send('f', '{bad')
    expect(take()).toEqual([])
    send('o', { id: 's1', mode: 'inline' })
    send('f', { sf: 's1', s: 1, ops: [] })
    expect(take()).toEqual([{ e: { ev: 'ack', sf: 's1', s: 1 } }])
  })

  it('reports an interrupted chunked message', () => {
    const { send, take } = opened()
    send('f', '{"sf":', 'c=k7;m=1;')
    send('q', { q: 'blobs', ids: [] })
    expect(take()).toEqual([
      { e: { ev: 'error', msg: 'chunked f message c=k7 dropped: interrupted' } },
      { r: { r: 'blobs', have: [] } }
    ])
  })
})

describe('TspHostSession blobs', () => {
  it('stores blobs by sha256 and answers blobs queries in the order asked', () => {
    const { send, take, session } = opened()
    const blobs = vi.fn()
    session.subscribeBlobs(blobs)
    const bytes = new TextEncoder().encode('png bytes')
    const id = bytesToHex(sha256(bytes))
    send('b', btoa('png bytes'), 'mime=image/png;id=ignored;')
    expect(blobs).toHaveBeenCalledTimes(1)
    expect(session.getBlob(id)).toEqual({ mime: 'image/png', bytes })
    send('q', { q: 'blobs', ids: ['missing', id] })
    expect(take()).toEqual([{ r: { r: 'blobs', have: [id] } }])
  })

  it('rejects malformed base64', () => {
    const { send, take } = opened()
    send('b', 'a b', 'mime=image/png;')
    expect(take()).toEqual([{ e: { ev: 'error', msg: 'malformed b body: invalid base64' } }])
  })
})
