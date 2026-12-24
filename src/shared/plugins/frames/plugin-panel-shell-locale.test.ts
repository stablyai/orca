import { runInThisContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { FRAME_EVENTS } from './plugin-frame-bridge'
import { buildPluginGuestShellHtml } from './plugin-panel-shell'
import { PLUGIN_PROTOCOL_VERSION } from './plugin-protocol'

type ShellOrca = {
  readonly locale: string
  on(event: string, handler: (payload: unknown) => unknown): { dispose(): void }
}

type ShellWindow = {
  __orcaPluginFrameTransport: {
    send(message: unknown): void
    subscribe(receive: (message: unknown) => void): void
  }
  addEventListener(): void
  orca?: unknown
}

type ShellDocument = {
  documentElement: { classList: { add(name: string): void; remove(...names: string[]): void } }
  getElementById(): null
}

type ShellRunner = (
  window: ShellWindow,
  document: ShellDocument,
  navigator: { language: string }
) => void

function isShellOrca(value: unknown): value is ShellOrca {
  return (
    typeof value === 'object' &&
    value !== null &&
    'locale' in value &&
    typeof value.locale === 'string' &&
    'on' in value &&
    typeof value.on === 'function'
  )
}

function bootFrameShell(navigatorLanguage = 'en-US'): {
  orca: ShellOrca
  deliver: (event: string, payload: unknown) => void
} {
  const html = buildPluginGuestShellHtml('', 'panel')
  const script = /<script>\n'use strict'\n([\s\S]*?)<\/script>/.exec(html)?.[1]
  if (!script) {
    throw new Error('frame shell script missing')
  }
  let receive: (message: unknown) => void = () => {}
  const frameWindow: ShellWindow = {
    __orcaPluginFrameTransport: {
      send: () => {},
      subscribe: (fn) => {
        receive = fn
      }
    },
    addEventListener: () => {}
  }
  const frameDocument: ShellDocument = {
    documentElement: { classList: { add: () => {}, remove: () => {} } },
    getElementById: () => null
  }
  const run: ShellRunner = runInThisContext(
    `(function (window, document, navigator) {\n'use strict'\n${script}\n})`
  )
  run(frameWindow, frameDocument, { language: navigatorLanguage })
  if (!isShellOrca(frameWindow.orca)) {
    throw new Error('frame shell did not expose window.orca')
  }
  return {
    orca: frameWindow.orca,
    deliver: (event, payload) =>
      receive({ orca: PLUGIN_PROTOCOL_VERSION, kind: 'evt', event, payload })
  }
}

describe('plugin frame shell locale updates', () => {
  it('updates orca.locale before invoking locale listeners and respects dispose', () => {
    const shell = bootFrameShell('en-US')
    shell.deliver(FRAME_EVENTS.hello, {
      protocol: PLUGIN_PROTOCOL_VERSION,
      surface: 'panel',
      api: { major: 1, minor: 0 },
      methods: [],
      theme: { colorScheme: 'dark', tokens: '' },
      locale: 'en'
    })
    expect(shell.orca.locale).toBe('en')

    const observed: { payload: unknown; getterInsideListener: string }[] = []
    const subscription = shell.orca.on('locale', (payload) => {
      observed.push({ payload, getterInsideListener: shell.orca.locale })
    })

    const localeEvent = 'locale' in FRAME_EVENTS ? FRAME_EVENTS.locale : 'locale'
    expect('locale' in FRAME_EVENTS).toBe(true)
    shell.deliver(localeEvent, { locale: 'zh-Hans' })

    expect(shell.orca.locale).toBe('zh-Hans')
    expect(observed).toEqual([{ payload: { locale: 'zh-Hans' }, getterInsideListener: 'zh-Hans' }])

    subscription.dispose()
    shell.deliver(localeEvent, { locale: 'ja' })
    expect(shell.orca.locale).toBe('ja')
    expect(observed).toHaveLength(1)
  })

  it('ignores malformed or empty locale payloads without throwing or overwriting orca.locale', () => {
    const shell = bootFrameShell('en-US')
    shell.deliver(FRAME_EVENTS.hello, {
      protocol: PLUGIN_PROTOCOL_VERSION,
      surface: 'panel',
      api: { major: 1, minor: 0 },
      methods: [],
      theme: { colorScheme: 'dark', tokens: '' },
      locale: 'fr'
    })
    const seen: unknown[] = []
    shell.orca.on('locale', (payload) => seen.push(payload))

    for (const bad of [
      null,
      undefined,
      'de',
      123,
      {},
      { locale: '' },
      { locale: '   ' },
      { locale: 42 }
    ]) {
      expect(() => shell.deliver('locale', bad)).not.toThrow()
    }
    expect(shell.orca.locale).toBe('fr')
    expect(seen).toEqual([])
  })
})
