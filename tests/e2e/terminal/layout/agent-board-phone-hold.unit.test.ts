import type { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PTY_A,
  setupMainOwnedWorkspace
} from '../../../../src/main/runtime/terminal/layout/main-owned-workspace-runtime-fixture'
import { RpcDispatcher } from '../../../../src/main/runtime/rpc/dispatcher'
import { TERMINAL_MULTIPLEX_METHODS } from '../../../../src/main/runtime/rpc/methods/terminal/terminal-multiplex-method'
import { toRemoteRuntimePtyId } from '../../../../src/shared/remote-runtime/remote-runtime-pty-id'
import {
  decodeTerminalStreamFrame,
  type TerminalStreamFrame
} from '../../../../src/shared/terminal/stream/terminal-stream-protocol'
import {
  getRemoteRuntimeTerminalMultiplexer,
  resetRemoteRuntimeTerminalMultiplexersForTests
} from '@/runtime/hosted-terminals/streams/registry/remote-runtime-terminal-multiplexer-registry'
import type { RecordedRuntimeSubscriptionCallbacks } from '@/runtime/rpc/testing/runtime-environment-bridge-fixture'
import { stubRuntimeEnvironmentBridge } from '@/runtime/rpc/testing/runtime-environment-bridge-fixture'
import { createPreviewGridClaim } from '@/components/dashboard/terminal-preview/geometry/preview-grid-claim'
import { subscribeToPreview } from '@/components/dashboard/terminal-preview/transport/preview-subscription'
import { remotePreviewPhoneHold } from '@/components/dashboard/terminal-preview/transport/remote-runtime-terminal-preview-api'
import { terminalPreviewApiFor } from '@/components/dashboard/terminal-preview/transport/terminal-preview-api'

// Real preview client and real headless host; only the PTY, the byte transport and the pixels are fake.
const PHONE = { cols: 45, rows: 20 }
const DESKTOP = { cols: 120, rows: 32 }
// A 12px font's cell. At 845px wide, xterm's rounded canvas reads 117 columns from 45 but 116 from 120.
const CELL = { width: 7.225, height: 14 }
const DIALOG_PX = { width: 845, height: 500 }
const DIALOG = '116x35'

const closers: (() => void)[] = []

async function startHost(opts: { mobileAutoRestoreFitMs?: number; spawnSize?: null } = {}) {
  const { runtime, handleOf } = await setupMainOwnedWorkspace(opts)
  let size = opts.spawnSize === null ? null : DESKTOP
  const resizes: string[] = []
  const written: string[] = []
  runtime.setPtyController({
    write: (_ptyId, data) => {
      written.push(data)
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => null,
    resize: (_ptyId, cols, rows) => {
      size = { cols, rows }
      resizes.push(`${cols}x${rows}`)
      return true
    },
    getSize: () => size
  })
  const dispatcher = new RpcDispatcher({ runtime, methods: TERMINAL_MULTIPLEX_METHODS })
  // News of who holds the size waits here while the board's link is slow.
  let lateNews: (() => void)[] | null = null
  stubRuntimeEnvironmentBridge({
    subscribe: async (
      { selector }: { selector: string },
      callbacks: RecordedRuntimeSubscriptionCallbacks
    ) => {
      const frames = new Map<number, (frame: TerminalStreamFrame) => void>()
      const closed = new AbortController()
      void dispatcher.dispatchStreaming(
        { id: selector, authToken: 'test', method: 'terminal.multiplex', params: {} },
        (json) => {
          const response = JSON.parse(json)
          const deliver = (): void => callbacks.onResponse(response)
          if (selector === 'board' && lateNews && response.result.type.endsWith('-changed')) {
            lateNews.push(deliver)
          } else {
            deliver()
          }
        },
        {
          connectionId: selector,
          signal: closed.signal,
          sendBinary: (bytes) => {
            callbacks.onBinary?.(bytes)
            return true
          },
          registerBinaryStreamHandler: (streamId, handler) => {
            frames.set(streamId, handler)
            return () => frames.delete(streamId)
          }
        }
      )
      return {
        unsubscribe: () => closed.abort(),
        sendBinary: (bytes: Uint8Array<ArrayBuffer>) => {
          const frame = decodeTerminalStreamFrame(bytes)
          if (frame) {
            frames.get(frame.streamId)?.(frame)
          }
        }
      }
    }
  })
  return {
    runtime,
    handle: handleOf(PTY_A),
    resizes,
    written,
    size: () => `${size?.cols}x${size?.rows}`,
    delayNews: () => {
      lateNews = []
    },
    deliverNews: () => {
      const waiting = lateNews ?? []
      lateNews = null
      for (const deliver of waiting) {
        deliver()
      }
    }
  }
}

type Host = Awaited<ReturnType<typeof startHost>>

async function openPane(host: Host) {
  const pane = await getRemoteRuntimeTerminalMultiplexer('pane').subscribeTerminal({
    terminal: host.handle,
    client: { id: 'desktop-pane', type: 'desktop' },
    callbacks: { onData: () => {}, onSnapshot: () => {} }
  })
  await vi.advanceTimersByTimeAsync(50)
  pane.claimViewport(DESKTOP.cols, DESKTOP.rows)
  await vi.advanceTimersByTimeAsync(50)
  return pane
}

async function phoneTakesSize({ runtime, resizes }: Host): Promise<void> {
  await runtime.handleMobileSubscribe(PTY_A, 'phone', PHONE)
  runtime.setMobileDisplayMode(PTY_A, 'auto')
  await runtime.applyMobileDisplayMode(PTY_A)
  resizes.length = 0
}

async function phoneLeaves({ runtime }: Host): Promise<void> {
  runtime.handleMobileUnsubscribe(PTY_A, 'phone')
  await vi.advanceTimersByTimeAsync(1_000)
}

/** Mounts what AgentTerminalPreview does per terminal, over a box measured in fake pixels. */
async function openDialog(host: Host) {
  const ptyId = toRemoteRuntimePtyId(host.handle, 'board')
  const api = terminalPreviewApiFor(ptyId)
  const box = { clientWidth: DIALOG_PX.width, clientHeight: DIALOG_PX.height }
  const terminal = { cols: 0, rows: 0 }
  const gridClaim = createPreviewGridClaim({
    ptyId,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the claim reads only the parent's client size.
    container: { parentElement: box } as unknown as HTMLElement,
    getTerminal: () => {
      const canvas = { width: CELL.width * terminal.cols, height: CELL.height * terminal.rows }
      const css = { width: Math.round(canvas.width), height: Math.round(canvas.height) }
      const cssCell = { width: css.width / terminal.cols, height: css.height / terminal.rows }
      const dimensions = { device: { canvas, cell: CELL }, css: { canvas: css, cell: cssCell } }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the claim reads only xterm's dimensions.
      return { ...terminal, dimensions } as unknown as Terminal
    }
  })
  const unsubscribe = subscribeToPreview(api, ptyId, {
    replay: ({ snapshot }) => {
      terminal.cols = snapshot!.cols
      terminal.rows = snapshot!.rows
      gridClaim.schedule()
    },
    write: (_data, done) => done(),
    resetGrid: gridClaim.reset,
    unavailable: () => {}
  })
  const close = (): void => {
    unsubscribe()
    gridClaim.dispose()
  }
  closers.push(close)
  await vi.advanceTimersByTimeAsync(1_000)
  return {
    close,
    hold: () => remotePreviewPhoneHold(ptyId),
    shows: () => `${terminal.cols}x${terminal.rows}`,
    type: (data: string) => api.input(ptyId, data),
    widen: async (px: number) => {
      box.clientWidth += px
      gridClaim.schedule()
      await vi.advanceTimersByTimeAsync(1_000)
    }
  }
}

describe('agent-board preview of a terminal a phone sized', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    for (const close of closers.splice(0)) {
      close()
    }
    resetRemoteRuntimeTerminalMultiplexersForTests()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('keeps the held size for the phone and still delivers typing', async () => {
    const host = await startHost()
    await phoneTakesSize(host)
    const dialog = await openDialog(host)
    expect(dialog.hold()).toBe('driving')
    await dialog.type('dropped')

    await phoneLeaves(host)
    expect(dialog.hold()).toBe('held')
    await dialog.widen(100)
    await dialog.type('kept')
    await vi.advanceTimersByTimeAsync(50)
    dialog.close()
    await openDialog(host)

    await host.runtime.handleMobileSubscribe(PTY_A, 'phone', PHONE)
    expect(host.runtime.getMobileDisplayMode(PTY_A)).toBe('auto')
    expect(host.size()).toBe('45x20')
    expect(host.resizes).toEqual([])
    expect(host.written).toEqual(['kept'])
  })

  it('leaves a restored size with the desktop pane when the board hears of it late', async () => {
    const host = await startHost()
    const pane = await openPane(host)
    await phoneTakesSize(host)
    await phoneLeaves(host)
    const dialog = await openDialog(host)

    host.delayNews()
    await host.runtime.reclaimTerminalForDesktop(PTY_A)
    pane.claimViewport(DESKTOP.cols, DESKTOP.rows)
    await vi.advanceTimersByTimeAsync(50)
    host.deliverNews()
    await vi.advanceTimersByTimeAsync(1_000)

    expect(host.resizes).toEqual(['120x32'])
    expect(dialog.hold()).toBeNull()
    expect(dialog.shows()).toBe('120x32')
  })

  it('resizes once when a finite hold ends, then follows a real one-column resize', async () => {
    const host = await startHost({ mobileAutoRestoreFitMs: 5_000 })
    await openPane(host)
    await phoneTakesSize(host)
    const dialog = await openDialog(host)
    await phoneLeaves(host)

    await vi.advanceTimersByTimeAsync(10_000)
    expect(host.resizes).toEqual(['120x32'])

    await dialog.widen(1)
    expect(host.resizes).toEqual(['120x32', '117x35'])
  })

  it('claims once when no phone holds the size, and follows one more column', async () => {
    const host = await startHost()
    const dialog = await openDialog(host)
    expect(host.resizes).toEqual([DIALOG])

    await dialog.widen(1)
    expect(host.resizes).toEqual([DIALOG, '117x35'])
  })

  it.each([
    { holder: 'no phone', phone: false, resizes: [DIALOG] },
    { holder: 'a phone', phone: true, resizes: [] }
  ])('waits for news of the holder, then settles for $holder', async ({ phone, resizes }) => {
    const host = await startHost()
    if (phone) {
      await phoneTakesSize(host)
      await phoneLeaves(host)
    }
    host.delayNews()
    await openDialog(host)
    expect(host.resizes).toEqual([])

    host.deliverNews()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(host.resizes).toEqual(resizes)
  })

  it('still claims from a host whose first hold report has no size', async () => {
    const host = await startHost({ spawnSize: null })
    await openDialog(host)
    expect(host.resizes).toEqual([DIALOG])
  })

  it.each(['before', 'after'])('sends nothing once closed %s the holder is known', async (when) => {
    const host = await startHost()
    await phoneTakesSize(host)
    await phoneLeaves(host)
    host.delayNews()
    const dialog = await openDialog(host)
    if (when === 'after') {
      host.deliverNews()
    }
    expect(host.runtime.hasRemoteTerminalViewSubscriber(PTY_A)).toBe(true)
    dialog.close()
    host.deliverNews()
    await host.runtime.reclaimTerminalForDesktop(PTY_A)
    await vi.advanceTimersByTimeAsync(1_000)

    expect(dialog.hold()).toBeNull()
    expect(host.resizes).toEqual(['120x32'])
    expect(host.runtime.hasRemoteTerminalViewSubscriber(PTY_A)).toBe(false)
  })
})
