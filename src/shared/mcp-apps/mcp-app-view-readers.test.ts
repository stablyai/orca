import { describe, expect, it } from 'vitest'
import { readMcpAppToolUi, readNativeChatMcpApp } from './mcp-app-tool-ui'
import { buildMcpAppViewDocument } from './mcp-app-view-document'
import { readMcpAppToolResult, readMcpAppViewDocument } from './mcp-app-view-record'

describe('MCP App view readers', () => {
  it("reads a tool's view from the nested key and the deprecated flat one, and nothing else", () => {
    const both = ['model', 'app']
    const cases: [unknown, string | null, string[]][] = [
      [{ ui: { resourceUri: 'ui://a/b' } }, 'ui://a/b', both],
      [{ 'ui/resourceUri': 'ui://a/b' }, 'ui://a/b', both],
      [{ ui: { resourceUri: 'ui://a/b', visibility: ['app'] } }, 'ui://a/b', ['app']],
      [{ ui: { visibility: ['app', 'everyone'] } }, null, ['app']],
      [{ ui: { resourceUri: 'https://example.com/x' } }, null, both],
      [{ ui: { resourceUri: 'ui://' } }, null, both],
      [{ ui: { resourceUri: `ui://${'a'.repeat(2048)}` } }, null, both],
      [{ ui: { resourceUri: 'ui://a/b', visibility: 'app' } }, 'ui://a/b', []],
      [{ ui: 'ui://a/b' }, null, []],
      [undefined, null, both]
    ]
    for (const [meta, resourceUri, visibility] of cases) {
      expect(readMcpAppToolUi(meta)).toEqual({ resourceUri, visibility })
    }
  })

  it('reads the marker back only when every part is in bounds', () => {
    const marker = { server: 'fixture', tool: 'show', resourceUri: 'ui://fixture/view.html' }
    expect(readNativeChatMcpApp({ ...marker, extra: 1 })).toEqual(marker)
    expect(readNativeChatMcpApp({ ...marker, resourceUri: 'file:///etc/passwd' })).toBeNull()
    expect(readNativeChatMcpApp({ ...marker, server: '' })).toBeNull()
    expect(readNativeChatMcpApp('ui://fixture/view.html')).toBeNull()
  })

  it('takes a full result only from a value that carries what a full result has', () => {
    expect(
      readMcpAppToolResult({
        content: '{"count":3}',
        structuredContent: { count: 3 },
        _meta: { a: 1 }
      })
    ).toEqual({
      content: [{ type: 'text', text: '{"count":3}' }],
      structuredContent: { count: 3 },
      _meta: { a: 1 }
    })
    expect(
      readMcpAppToolResult({ content: [{ type: 'text', text: 'hi' }], isError: true })
    ).toEqual({
      content: [{ type: 'text', text: 'hi' }],
      isError: true
    })
    for (const plain of [
      'text',
      ['a'],
      null,
      undefined,
      { stdout: 'x' },
      { content: 'only text' }
    ]) {
      expect(readMcpAppToolResult(plain)).toBeNull()
    }
  })

  it("takes a view's document only from HTML of the MCP App type, within the size limit", () => {
    const uri = 'ui://fixture/view.html'
    const item = { uri, mimeType: 'text/html;profile=mcp-app', text: '<p>hi</p>' }
    expect(
      readMcpAppViewDocument(
        [
          {
            ...item,
            _meta: {
              ui: {
                csp: { connectDomains: ['https://api.example.com', 7], frameDomains: 'x' },
                permissions: { camera: {}, usb: {} },
                prefersBorder: false
              }
            }
          }
        ],
        uri
      )
    ).toEqual({
      ok: true,
      document: {
        html: '<p>hi</p>',
        csp: { connectDomains: ['https://api.example.com'] },
        permissions: { camera: {} },
        prefersBorder: false
      }
    })
    expect(
      readMcpAppViewDocument([{ uri, mimeType: item.mimeType, blob: 'PHA+w6k8L3A+' }], uri)
    ).toEqual({
      ok: true,
      document: { html: '<p>é</p>' }
    })
    const refused = { ok: false, error: 'resource_unavailable' }
    expect(readMcpAppViewDocument([{ ...item, mimeType: 'text/html' }], uri)).toEqual(refused)
    expect(readMcpAppViewDocument([{ uri, mimeType: item.mimeType }], uri)).toEqual(refused)
    expect(readMcpAppViewDocument([{ ...item, blob: '%%%', text: undefined }], uri)).toEqual(
      refused
    )
    expect(readMcpAppViewDocument('<p>hi</p>', uri)).toEqual(refused)
    expect(
      readMcpAppViewDocument([{ ...item, text: 'x'.repeat(4 * 1024 * 1024 + 1) }], uri)
    ).toEqual({ ok: false, error: 'too_large' })
  })

  it("parses Orca's policy before any byte of the view, so the view's own policy cannot loosen it", () => {
    const hostile = '<meta http-equiv="Content-Security-Policy" content="default-src *"><p>view</p>'
    const built = buildMcpAppViewDocument({
      html: hostile,
      csp: "default-src 'none'",
      channel: 'c1'
    })
    const policyAt = built.indexOf(`content="default-src 'none'"`)
    expect(policyAt).toBeGreaterThan(0)
    expect(policyAt).toBeLessThan(built.indexOf('<script>'))
    expect(built.indexOf('<script>')).toBeLessThan(built.indexOf(hostile))
    expect(built.endsWith(hostile)).toBe(true)
  })
})
