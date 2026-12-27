import { describe, expect, it } from 'vitest'
import {
  NATIVE_CHAT_A2UI_FENCE_LANG,
  NATIVE_CHAT_A2UI_MAX_FENCE_LENGTH,
  extractA2uiFences,
  parseA2uiFenceSource
} from './native-chat-a2ui-fence'

function expectParsed(source: string) {
  const result = parseA2uiFenceSource(source)
  expect(result.status, source.slice(0, 80)).toBe('parsed')
  return result.status === 'parsed' ? result.messages : []
}

const CATALOG_ID = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json'

const V1_WIRE = [
  {
    version: '1.0',
    createSurface: {
      surfaceId: 'order_summary',
      catalogId: CATALOG_ID,
      components: [
        { id: 'root', component: 'Card', child: 'col' },
        { id: 'col', component: 'Column', children: ['headline', 'confirm_btn'] },
        { id: 'headline', component: 'Text', text: { '@path': '/summaryText' } },
        {
          id: 'confirm_btn',
          component: 'Button',
          child: 'confirm_label',
          action: {
            event: {
              name: 'confirm_order',
              context: { orderId: { '@path': '/orderId' } }
            }
          }
        },
        { id: 'confirm_label', component: 'Text', text: 'Confirm order' }
      ],
      dataModel: { orderId: 'ORD-4821', summaryText: '2 items ready' }
    }
  },
  {
    version: '1.0',
    updateComponents: {
      surfaceId: 'order_summary',
      components: [{ id: 'headline', component: 'Text', text: 'done' }]
    }
  },
  {
    version: '1.0',
    updateDataModel: { surfaceId: 'order_summary', path: '/', value: { orderId: 'ORD-9' } }
  },
  { version: '1.0', deleteSurface: { surfaceId: 'order_summary' } }
]

describe('a2ui fence extraction', () => {
  it('extracts a2ui fences amid prose and other languages', () => {
    const source = [
      'Let me build the surface:',
      '',
      '```json',
      '{"theme": "dark"}',
      '```',
      '',
      '```a2ui',
      '{"version":"1.0","deleteSurface":{"surfaceId":"s1"}}',
      '{"version":"1.0","updateComponents":{"surfaceId":"s1","components":[]}}',
      '```',
      '',
      'Even inside another fence it stays code:',
      '',
      '````json',
      '```a2ui',
      '{"version":"1.0","deleteSurface":{"surfaceId":"nested"}}',
      '```',
      '````',
      '',
      '```a2ui title="orders"',
      '{"version":"1.0","deleteSurface":{"surfaceId":"s2"}}',
      '```',
      '',
      '```a2ui-json',
      '{"version":"1.0","deleteSurface":{"surfaceId":"wrongLang"}}',
      '```',
      '',
      'That is all.'
    ].join('\n')

    const blocks = extractA2uiFences(source)
    expect(blocks).toHaveLength(2)

    const [first, second] = blocks
    expect(first.text).toBe(
      `{"version":"1.0","deleteSurface":{"surfaceId":"s1"}}\n{"version":"1.0","updateComponents":{"surfaceId":"s1","components":[]}}`
    )
    const firstStart = source.indexOf('```a2ui\n') + '```a2ui\n'.length
    expect(first.start).toBe(firstStart)
    expect(source.slice(first.start, first.end)).toBe(first.text)

    expect(second.text).toBe('{"version":"1.0","deleteSurface":{"surfaceId":"s2"}}')
    const titled = '```a2ui title="orders"\n'
    expect(second.start).toBe(source.indexOf(titled) + titled.length)
    expect(source.slice(second.start, second.end)).toBe(second.text)
  })

  it('handles tilde, indentation, multiple blocks and the length cap', () => {
    const cap = NATIVE_CHAT_A2UI_MAX_FENCE_LENGTH
    const tildeBody = '{"version":"1.0","deleteSurface":{"surfaceId":"tilde"}}'
    const indentBody = '{"version":"1.0","deleteSurface":{"surfaceId":"indented"}}'
    const capPrefix = '{"version":"1.0","deleteSurface":{"surfaceId":"atCap","pad":"'
    const capSuffix = '"}}'
    const exactCapBody =
      capPrefix + 'x'.repeat(cap - capPrefix.length - capSuffix.length) + capSuffix
    const overCapBody = `{"pad":"${'x'.repeat(cap)}"}`
    expect(exactCapBody).toHaveLength(cap)

    const source = [
      `~~~${NATIVE_CHAT_A2UI_FENCE_LANG}`,
      tildeBody,
      '~~~',
      '',
      '   ```a2ui',
      indentBody,
      '   ```',
      '',
      '    ```a2ui',
      '{"version":"1.0","deleteSurface":{"surfaceId":"tooDeep"}}',
      '    ```',
      '',
      '```a2ui',
      overCapBody,
      '```',
      '',
      '```a2ui',
      exactCapBody,
      '```'
    ].join('\n')

    const blocks = extractA2uiFences(source)
    expect(blocks.map((block) => block.text)).toEqual([tildeBody, indentBody, exactCapBody])
    for (const block of blocks) {
      expect(source.slice(block.start, block.end)).toBe(block.text)
    }
  })

  it('no fences is empty', () => {
    expect(extractA2uiFences('')).toEqual([])
    expect(extractA2uiFences('Plain prose, nothing fenced.')).toEqual([])
    expect(extractA2uiFences(['```json', '{"a":1}', '```'].join('\n'))).toEqual([])
    expect(extractA2uiFences(['```', 'no language', '```'].join('\n'))).toEqual([])
  })

  it('emits an unterminated fence at EOF with slice-exact offsets', () => {
    const complete = JSON.stringify({ version: '1.0', deleteSurface: { surfaceId: 'eof' } })
    const truncated = complete.slice(0, -8)
    const source = ['The stream breaks mid-fence:', '', '```a2ui', truncated].join('\n')

    const blocks = extractA2uiFences(source)
    expect(blocks).toHaveLength(1)
    const [block] = blocks
    expect(block.text).toBe(truncated)
    expect(source.slice(block.start, block.end)).toBe(block.text)
    expect(parseA2uiFenceSource(block.text).status).toBe('malformed')
  })
})

describe('a2ui fence parsing', () => {
  it('parses the v1.0 envelopes, array or single', () => {
    const messages = expectParsed(JSON.stringify(V1_WIRE))
    expect(messages).toHaveLength(4)
    expect(messages).toEqual(V1_WIRE)
    expect(messages[0]).toMatchObject({
      version: '1.0',
      createSurface: { surfaceId: 'order_summary', catalogId: CATALOG_ID }
    })

    const single = parseA2uiFenceSource(JSON.stringify(V1_WIRE[2]))
    expect(single).toEqual({ status: 'parsed', messages: [V1_WIRE[2]] })
  })

  it('keeps unknown keys', () => {
    const envelope = {
      version: '1.0',
      futureTopLevel: { ignored: true },
      createSurface: {
        surfaceId: 's',
        catalogId: 'cat',
        components: [{ id: 'root', component: 'Card', child: 'body', futureComponentProp: [1, 2] }],
        futureSurfaceProp: 'kept'
      }
    }
    expect(expectParsed(JSON.stringify(envelope))).toEqual([envelope])

    // An object carrying no known envelope key routes nowhere.
    const result = parseA2uiFenceSource('{"version":"1.0","futureEnvelope":{"whatever":true}}')
    expect(result.status).toBe('malformed')
  })

  it('streaming partials stay malformed', () => {
    const complete = JSON.stringify({ version: '1.0', deleteSurface: { surfaceId: 's' } })
    expect(expectParsed(complete)).toHaveLength(1)

    const partials: readonly (readonly [string, string])[] = [
      ['truncated envelope', complete.slice(0, -12)],
      ['truncated array', `[${complete}`],
      ['missing required fields', '{"version":"1.0","createSurface":{}}'],
      ['empty body', '']
    ]
    for (const [label, source] of partials) {
      const result = parseA2uiFenceSource(source)
      expect(result.status, label).toBe('malformed')
      const reason = result.status === 'malformed' ? result.reason : '(parsed)'
      expect(reason.length, label).toBeGreaterThan(0)
    }
  })

  it('tolerates v0.9 envelopes', () => {
    const mixed = [
      {
        version: '0.9',
        createSurface: {
          surfaceId: 'legacy',
          catalogId: 'cat',
          components: [{ id: 'root', component: 'Card', child: 'x' }]
        }
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'legacy',
          components: [{ id: 'root', component: 'Text', text: 'ok' }]
        }
      },
      // The official v0.9 wire writes the v prefix; it rides through unchanged.
      {
        version: 'v0.9',
        updateComponents: {
          surfaceId: 'legacy',
          components: [{ id: 'root', component: 'Text', text: 'v-prefixed' }]
        }
      },
      { version: '0.9', deleteSurface: { surfaceId: 'legacy' } }
    ]
    expect(expectParsed(JSON.stringify(mixed))).toEqual(mixed)

    // A version outside the union routes nowhere.
    const result = parseA2uiFenceSource('{"version":"2.0","deleteSurface":{"surfaceId":"s"}}')
    expect(result.status).toBe('malformed')
  })

  it("accepts a bare v0.9 create but keeps v1.0's component requirement", () => {
    const bare = { version: '0.9', createSurface: { surfaceId: 'legacy', catalogId: 'cat' } }
    expect(expectParsed(JSON.stringify(bare))).toEqual([bare])

    const v10 = parseA2uiFenceSource(
      '{"version":"1.0","createSurface":{"surfaceId":"s","catalogId":"cat"}}'
    )
    expect(v10.status).toBe('malformed')
  })

  it('rejects envelopes carrying more than one operation key', () => {
    // The loose deleteSurface member would route this and leave the null create behind.
    for (const source of [
      '{"version":"1.0","createSurface":null,"deleteSurface":{"surfaceId":"s"}}',
      '{"version":"1.0","createSurface":{"surfaceId":"s","catalogId":"c","components":[]},"deleteSurface":{"surfaceId":"s"}}',
      '{"version":"1.0","updateComponents":{"surfaceId":"s","components":[]},"updateDataModel":{"surfaceId":"s","path":"/","value":1}}'
    ]) {
      expect(parseA2uiFenceSource(source).status, source).toBe('malformed')
    }
  })

  it('keeps the length cap at the parse entry point the hosts call', () => {
    const oversized = JSON.stringify({
      version: '1.0',
      deleteSurface: { surfaceId: 's'.repeat(NATIVE_CHAT_A2UI_MAX_FENCE_LENGTH) }
    })
    const result = parseA2uiFenceSource(oversized)
    expect(result.status).toBe('malformed')
  })

  it('parses one message per line, including a stream caught mid-message', () => {
    const lines = [
      JSON.stringify(V1_WIRE[0]),
      JSON.stringify(V1_WIRE[1]),
      '{"version":"1.0","updateComponents":{"surfaceId":"order_summary","comp'
    ]
    const result = parseA2uiFenceSource(lines.join('\n'))
    expect(result.status).toBe('parsed')
    expect(result.status === 'parsed' ? result.messages : []).toEqual([V1_WIRE[0], V1_WIRE[1]])
  })

  it('costs a bad line its message, not the fence', () => {
    const source = [
      JSON.stringify(V1_WIRE[0]),
      '— as the agent put it —',
      JSON.stringify(V1_WIRE[1])
    ].join('\n')
    expect(expectParsed(source)).toEqual([V1_WIRE[0], V1_WIRE[1]])
  })
})
