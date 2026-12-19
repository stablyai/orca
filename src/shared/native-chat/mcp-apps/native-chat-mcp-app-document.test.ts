import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { buildMcpAppDocument, MCP_APP_DOCUMENT_HANDSHAKE } from './native-chat-mcp-app-document'

describe('buildMcpAppDocument', () => {
  it("parses the host's policy before any of the app's own markup", () => {
    const appPolicy = '<meta http-equiv="Content-Security-Policy" content="default-src *">'
    const build = (lead: string) =>
      buildMcpAppDocument({
        html: `${lead}<!DOCTYPE html>${appPolicy}<script>run()</script>`,
        csp: { connectDomains: ['https://api.example.com'], resourceDomains: ['https://esm.sh'] },
        colorScheme: 'dark',
        proof: 'proof'
      })
    const hostPolicy =
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; ' +
      "script-src 'unsafe-inline' https://esm.sh; style-src 'unsafe-inline' https://esm.sh; " +
      'img-src data: blob: https://esm.sh; font-src data: https://esm.sh; ' +
      'media-src data: blob: https://esm.sh; connect-src https://api.example.com; ' +
      "frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'\">"
    // A no-break space is no whitespace to the HTML parser: it would start the body.
    for (const lead of ['\uFEFF', '\n ', '\u00A0']) {
      const document = build(lead)
      expect(document.startsWith(`<!doctype html>${hostPolicy}`)).toBe(true)
      expect(document.indexOf(appPolicy)).toBeGreaterThan(document.indexOf('<script>(function'))
    }
  })

  it('reports only trusted non-modifier user interactions over the private bootstrap port', async () => {
    const html = buildMcpAppDocument({
      html: '<html><body><button>Run</button></body></html>',
      csp: undefined,
      colorScheme: 'dark',
      proof: 'proof-interaction'
    })
    const match = /<script>([\s\S]*?)<\/script>/.exec(html)
    if (!match) {
      throw new Error('Expected bootstrap script in document')
    }

    const listeners = new Map<string, ((event: Record<string, unknown>) => void)[]>()
    const docTarget = new EventTarget()
    let hostPort: MessagePort | undefined
    let handshakeData: unknown
    const hostMessages: unknown[] = []

    const sandboxWindow = {
      parent: {
        postMessage: (data: unknown, _origin: string, transfer?: MessagePort[]) => {
          handshakeData = data
          hostPort = transfer?.[0]
        }
      },
      addEventListener: (type: string, fn: (event: Record<string, unknown>) => void) => {
        const list = listeners.get(type) ?? []
        list.push(fn)
        listeners.set(type, list)
      },
      dispatchEvent: () => true
    }
    const sandboxDocument = {
      cookie: '',
      currentScript: { remove: () => {} },
      documentElement: { style: { colorScheme: '' } },
      addEventListener: docTarget.addEventListener.bind(docTarget),
      dispatchEvent: docTarget.dispatchEvent.bind(docTarget)
    }

    vm.runInNewContext(match[1], {
      window: sandboxWindow,
      document: sandboxDocument,
      MessageChannel,
      MessageEvent,
      Event
    })

    expect(handshakeData).toEqual({
      orca: MCP_APP_DOCUMENT_HANDSHAKE,
      proof: 'proof-interaction'
    })
    if (!hostPort) {
      throw new Error('Expected bootstrap handshake to transfer a MessagePort')
    }
    const barrier = Promise.withResolvers<void>()
    hostPort.onmessage = (event: MessageEvent) => {
      hostMessages.push(event.data)
      if (typeof event.data === 'object' && event.data !== null && 'alive' in event.data) {
        barrier.resolve()
      }
    }

    const emit = (type: string, event: Record<string, unknown>) => {
      for (const fn of listeners.get(type) ?? []) {
        fn(event)
      }
    }

    // Synthetic/untrusted events and modifier/navigation/repeat key presses must be ignored.
    emit('pointerdown', { isTrusted: false })
    emit('click', { isTrusted: false })
    emit('keydown', { isTrusted: false, key: 'Enter', repeat: false })
    emit('keydown', { isTrusted: true, key: 'Meta', repeat: false })
    emit('keydown', { isTrusted: true, key: 'Shift', repeat: false })
    emit('keydown', { isTrusted: true, key: 'Escape', repeat: false })
    emit('keydown', { isTrusted: true, key: 'Tab', repeat: false })
    emit('keydown', { isTrusted: true, key: 'a', repeat: true })

    // Trusted pointerdown, click, and regular keydown each report an interaction, followed by an alive probe as barrier.
    emit('pointerdown', { isTrusted: true })
    emit('click', { isTrusted: true })
    emit('keydown', { isTrusted: true, key: 'Enter', repeat: false })
    hostPort.postMessage({ alive: 42 })

    await barrier.promise

    expect(hostMessages).toEqual([
      { interaction: true },
      { interaction: true },
      { interaction: true },
      { alive: 42 }
    ])
    hostPort.close()
  })
})
