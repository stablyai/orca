// In-page stand-in for the native app's RN host: answers the page's bridge from the dev mock host.
import { handleRequest, resetMockHostState } from '@repo/mobile/scripts/mock-server-rpc-handlers'
import {
  BRIDGE_NATIVE_GRANTS,
  createBridgeInitFrame
} from '@repo/mobile/src/mobile-web-shell/bridge/protocol/bridge-init-frame'
import { MOBILE_WEB_PAGE_ROUTES } from '@repo/config/scripts/build/mobile-web-app/mobile-web-page-routes.mjs'

type Cfg = { insets: { top: number; bottom: number; left: number; right: number }; grants: string[]; route: string; reducedMotion?: boolean }
const g = globalThis as any
const cfg: Cfg = g.__harness
const native = (msg: unknown) => g.webkit?.messageHandlers?.harness?.postMessage(msg)
const log: unknown[][] = []
g.__harnessLog = log
let handler: ((e: { data: string }) => void) | null = null
const deliver = (json: string) => {
  const t = performance.now()
  handler?.({ data: json })
  if (json.includes('"backSwipe"') || json.includes('"statusBarTap"')) log.push(['in', t, performance.now() - t, json])
}
g.__deliverFromNative = deliver
const post = (frame: object) => setTimeout(() => deliver(JSON.stringify({ v: 1, ...frame })), 0)
const listeners = new Map<string, Set<(...a: unknown[]) => void>>()
const socket = {
  OPEN: 1,
  readyState: 1,
  on(e: string, f: (...a: unknown[]) => void) { (listeners.get(e) ?? listeners.set(e, new Set()).get(e)!).add(f); return socket },
  once(e: string, f: (...a: unknown[]) => void) { return socket.on(e, f) },
  off(e: string, f: (...a: unknown[]) => void) { listeners.get(e)?.delete(f); return socket },
  removeListener(e: string, f: (...a: unknown[]) => void) { return socket.off(e, f) },
  emit(e: string, ...a: unknown[]) { for (const f of listeners.get(e) ?? []) f(...a); return true },
  send() {},
  close() {}
}
resetMockHostState()
const connection = { state: 'connected', reconnectAttempt: 0, lastConnectedAt: 1, lastInboundAt: 1, generation: 0 }
const init = createBridgeInitFrame({
  sessionId: 'harness',
  buildId: 'harness-build',
  connection: connection as never,
  route: { pathname: cfg.route },
  pageRoutes: MOBILE_WEB_PAGE_ROUTES.map((r: { pathname: string }) => r.pathname),
  granted: [...BRIDGE_NATIVE_GRANTS, ...cfg.grants],
  host: { id: 'mock-host', name: 'Mock Mac', endpoint: 'ws://mock-host', lastConnected: 1 },
  storage: {},
  uiLocale: 'en',
  colorScheme: 'light',
  safeAreaInsets: cfg.insets,
  ownsHostArea: true
} as never)
function answerNative(frame: any) {
  const m = frame.method
  if (m === 'native.store.rows') return frame.params?.action === 'read' ? { values: (frame.params.keys ?? []).map(() => null), deferred: [] } : { written: true }
  if (m === 'native.storage.read') return { value: null }
  if (m === 'native.pairings.installations') return { installationIds: [] }
  if (m === 'native.clipboard.write' || m === 'native.a11y.announce') return { ok: true }
  if (m === 'native.clipboard.read') return { text: '' }
  if (m === 'native.speech.act') return { status: 'unsupported' }
  return undefined
}
function receive(json: string) {
  const frame = JSON.parse(json)
  if (frame.type === 'ready') return post(init)
  if (frame.type === 'notify') {
    if (frame.name === 'back-claim') native({ backClaim: frame.claimed === true })
    if (frame.name === 'navigate-back') native({ navigateBack: true })
    return
  }
  if (frame.type !== 'request' && frame.type !== 'subscribe') return
  if (frame.type === 'request' && String(frame.method).startsWith('native.')) {
    const result = answerNative(frame)
    if (result !== undefined) return post({ id: frame.id, type: 'reply', payload: { id: frame.id, ok: true, result, _meta: { runtimeId: 'harness' } } })
  }
  let seq = 0
  handleRequest(frame, (response: any) => {
    let reply: object = { type: 'reply', payload: response }
    if (frame.type === 'subscribe') {
      seq += 1
      reply = response.ok ? { type: 'event', seq, payload: response.result } : { type: 'error', error: { category: 'rpc', message: response.error.message, isRpcDeliveryUnknown: false } }
    }
    post({ id: frame.id, ...reply })
  }, socket as never, { nativeChat: { enabled: false }, forkedChats: false } as never)
}
const bridge = {}
Object.defineProperty(bridge, 'postMessage', { value: (json: string) => receive(json) })
Object.defineProperty(bridge, 'onmessage', { get: () => handler, set: (v) => { handler = typeof v === 'function' ? v : null } })
Object.defineProperty(bridge, '__deliver', { value: deliver })
Object.defineProperty(globalThis, 'orcaBridge', { value: bridge })

// Each frame from a swipe's first step until a second after it ends: where the top screen is drawn.
let tracked: HTMLElement | null = null
let until = 0
const deliverRaw = deliver
g.__deliverFromNative = (json: string) => {
  deliverRaw(json)
  if (!json.includes('"backSwipe"')) return
  if (tracked === null) {
    tracked = ([...document.querySelectorAll('div')] as HTMLElement[]).find((n) => /^translateX\([\d.]+%\)$/.test(n.style.transform)) ?? null
    if (tracked) requestAnimationFrame(sample)
  }
  until = json.includes('"end"') ? performance.now() + 1000 : Infinity
}
function sample(t: number) {
  if (tracked === null) return
  log.push(['frame', t, getComputedStyle(tracked).transform])
  if (performance.now() > until) { tracked = null; return }
  requestAnimationFrame(sample)
}
g.__harnessReport = () => JSON.stringify(log.splice(0))
