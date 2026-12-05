import { describe, expect, it } from 'vitest'
import { parseOrcaUiBlock } from './orca-ui-block'
import { orcaUiSetAt } from './orca-ui-data-model'
import { orcaUiActionMessage, parseOrcaUiActionMessage } from './orca-ui-action-message'
import { orcaUiBlocksOf } from './orca-ui-fence'
import { orcaUiTurnIssues } from './orca-ui-repair-note'
import { orcaUiChatSurfaces } from './orca-ui-chat-surfaces'
import { withoutNativeChatVisualDirectiveLines } from '../visuals/native-chat-visual-directive'

const CARD = `[
 {"version":"1.0","createSurface":{"surfaceId":"db","components":[
  {"id":"root","component":"Card","child":"col"},
  {"id":"col","component":"Column","children":["title","pick"]},
  {"id":"title","component":"Text","text":"Pick a database"},
  {"id":"pick","component":"Button","child":"title","action":{"event":{"name":"choose","context":{"db":"pg"}}}}
 ],"dataModel":{"n":1}}}
]`

describe('orca-ui blocks', () => {
  it('grows a streamed card one complete component at a time', () => {
    const cut = CARD.indexOf('"Pick a data') + 6
    const streamed = parseOrcaUiBlock(CARD.slice(0, cut), false)
    const create = streamed.messages[0]
    expect(streamed.issues).toEqual([])
    expect('createSurface' in create && create.createSurface.components?.map((c) => c.id)).toEqual([
      'root',
      'col'
    ])
    const done = parseOrcaUiBlock(CARD, true)
    expect(done.issues).toEqual([])
    expect('createSurface' in done.messages[0] && done.messages[0].createSurface.dataModel).toEqual(
      { n: 1 }
    )
  })

  it('reports a finished block that never closes or does not parse, with where', () => {
    expect(parseOrcaUiBlock(CARD.slice(0, 40), true).issues[0].message).toMatch(/ends early/)
    expect(parseOrcaUiBlock('[{"version":"1.0",}]', true).issues[0].message).toMatch(
      /doesn't parse: .* at line 1, column 19/
    )
  })

  it('finds card fences and file lines in order, outside other code', () => {
    const text = [
      'Here:',
      '```orca-ui',
      '[]',
      '```',
      '````markdown',
      '```orca-ui',
      'example only',
      '```',
      '````',
      '::orca-ui{file="big-1a2b.json"}'
    ].join('\n')
    expect(orcaUiBlocksOf(text)).toEqual([
      { kind: 'inline', source: '[]', closed: true },
      { kind: 'file', file: 'big-1a2b.json' }
    ])
    expect(withoutNativeChatVisualDirectiveLines(`${text}\n\nAfter`)).toBe(
      ['Here:', '````markdown', '```orca-ui', 'example only', '```', '````', '', 'After'].join('\n')
    )
  })

  it('never writes through __proto__', () => {
    const written = orcaUiSetAt({}, ['__proto__', 'polluted'], true)
    const plain: Record<string, unknown> = {}
    expect(plain.polluted).toBeUndefined()
    expect(Object.getPrototypeOf(written)).toBe(Object.prototype)
  })

  it('round-trips a click: the bubble line, the action for the agent, nothing in copy', () => {
    const action = {
      name: 'choose',
      surfaceId: 'db',
      sourceComponentId: 'pick',
      timestamp: '2026-12-04T10:00:00.000Z',
      context: { db: 'pg', note: 'a\n```\nb' },
      userMessage: 'Chose Postgres'
    }
    const text = orcaUiActionMessage(action, 'Postgres')
    expect(parseOrcaUiActionMessage(text)).toEqual({ line: '↳ Chose Postgres', action })
    expect(withoutNativeChatVisualDirectiveLines(text)).toBe('↳ Chose Postgres')
  })

  it('checks a turn against the cards before it', () => {
    const earlier = `\`\`\`orca-ui\n${CARD}\n\`\`\``
    const update = (surfaceId: string): string =>
      `\`\`\`orca-ui\n{"version":"1.0","updateDataModel":{"surfaceId":"${surfaceId}","path":"/n","value":2}}\n\`\`\``
    expect(orcaUiTurnIssues([earlier], [update('db')])).toEqual([])
    expect(orcaUiTurnIssues([earlier], [update('nope')])).toEqual([
      {
        block: 1,
        issues: [expect.objectContaining({ path: '/updateDataModel/surfaceId', surfaceId: 'nope' })]
      }
    ])
  })

  it('draws saved edits only on the revision they were made on, never into later agent data', () => {
    const fence = (body: string): string => `\`\`\`orca-ui\n${body}\n\`\`\``
    const made = { id: 'r1', final: true, text: fence(CARD) }
    const later = {
      id: 'r2',
      final: true,
      text: fence('{"version":"1.0","updateDataModel":{"surfaceId":"db","path":"/m","value":2}}')
    }
    const patches = { '/n': 9, '/list': ['a'], '/list/0': 'b', '#chosen': 'pick' }
    const saved = new Map([['db', { base: 1, at: 'r1', patches }]])
    const at = (replies: (typeof made)[]) =>
      orcaUiChatSurfaces(replies, saved, () => undefined, new Map())
    const first = at([made])
    expect(first.surfaces.get('db')).toMatchObject({
      dataModel: { n: 9, list: ['b'] },
      chosen: 'pick'
    })
    // Drawing a nested edit never writes into the saved edit it sits under.
    expect(patches['/list']).toEqual(['a'])
    const second = at([made, later])
    expect(second.surfaces.get('db')?.dataModel).toEqual({ n: 1, m: 2 })
    expect(second.surfaces.get('db')?.chosen).toBeUndefined()
    expect(second.lastIn.get('db')).toBe('r2')
  })
})
