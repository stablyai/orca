import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import {
  medianMainLag,
  percentile,
  sendSyntheticKeyBurst,
  summarizeTypingRepeats,
  summarizeTypingSamples,
  type MainLagSummary,
  type TypingLatencyRepeat,
  type TypingLatencySummary
} from './multi-window-typing-stats'

export { medianMainLag, type MainLagSummary, type TypingLatencyRepeat, type TypingLatencySummary }

export type FrameMonitorSummary = {
  readonly frames: number
  readonly gapP50: number
  readonly gapP99: number
  readonly gapMax: number
  readonly longFrames50: number
  readonly longTasks: number
  readonly longTaskMs: number
}

type FrameMonitorState = {
  longTasks: number[]
  gaps: number[]
  run: boolean
  last: number | null
  observer: PerformanceObserver | null
}

type TypingProbeState = {
  samples: [number, number][]
  pending: { t: number; cx: number; cy: number; parsedAt?: number } | null
  cleanup: () => void
}

type EventLoopHistogramLike = {
  enable: () => void
  disable: () => void
  percentile: (p: number) => number
  max: number
}

declare global {
  var __mwBudgetLag: EventLoopHistogramLike | undefined
  var __mwCreatedByWebContentsId: Map<number, number> | undefined

  // oxlint-disable-next-line typescript/consistent-type-definitions -- Global Window augmentation requires an interface declaration.
  interface Window {
    __mwBudgetFrames?: FrameMonitorState
    __mwBudgetTyping?: TypingProbeState
    __mwFirstTerminalFrame?: number
    __mwBootMarks?: Record<string, number>
  }
}

export async function startMainEventLoopMonitor(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => {
    const perfHooks = process.getBuiltinModule('node:perf_hooks')
    globalThis.__mwBudgetLag?.disable()
    const histogram = perfHooks.monitorEventLoopDelay({ resolution: 10 })
    histogram.enable()
    globalThis.__mwBudgetLag = histogram
  })
}

export async function stopMainEventLoopMonitor(app: ElectronApplication): Promise<MainLagSummary> {
  return app.evaluate(() => {
    const histogram = globalThis.__mwBudgetLag
    if (!histogram) {
      throw new Error('Main event-loop monitor was not started')
    }
    histogram.disable()
    delete globalThis.__mwBudgetLag
    const toMs = (ns: number): number => Math.round((ns / 1e6) * 10) / 10
    return {
      p50: toMs(histogram.percentile(50)),
      p95: toMs(histogram.percentile(95)),
      p99: toMs(histogram.percentile(99)),
      max: toMs(histogram.max)
    }
  })
}

export async function startFrameMonitor(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state: FrameMonitorState = {
      longTasks: [],
      gaps: [],
      run: true,
      last: null,
      observer: null
    }
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          state.longTasks.push(entry.duration)
        }
      })
      observer.observe({ type: 'longtask', buffered: false })
      state.observer = observer
    } catch {
      state.observer = null
    }
    const tick = (now: number): void => {
      if (state.last !== null) {
        state.gaps.push(now - state.last)
      }
      state.last = now
      if (state.run) {
        requestAnimationFrame(tick)
      }
    }
    requestAnimationFrame(tick)
    window.__mwBudgetFrames = state
  })
}

export async function stopFrameMonitor(page: Page): Promise<FrameMonitorSummary> {
  const raw = await page.evaluate(() => {
    const state = window.__mwBudgetFrames
    if (!state) {
      throw new Error('Frame monitor was not started')
    }
    state.run = false
    state.observer?.disconnect()
    delete window.__mwBudgetFrames
    return { gaps: state.gaps, longTasks: state.longTasks }
  })
  return {
    frames: raw.gaps.length,
    gapP50: percentile(raw.gaps, 0.5),
    gapP99: percentile(raw.gaps, 0.99),
    gapMax: percentile(raw.gaps, 1),
    longFrames50: raw.gaps.filter((gap) => gap > 50).length,
    longTasks: raw.longTasks.length,
    longTaskMs: Math.round(raw.longTasks.reduce((sum, duration) => sum + duration, 0))
  }
}

export async function measureTypingLatency(
  app: ElectronApplication,
  page: Page,
  windowKey: string,
  keys: number,
  gapMs = 55,
  options: { readonly repeats?: number; readonly warmupKeys?: number } = {}
): Promise<TypingLatencySummary> {
  const repeatCount = Math.max(1, options.repeats ?? 3)
  const warmupKeys = Math.max(0, options.warmupKeys ?? 8)

  await page.evaluate(() => {
    const store = window.__store?.getState()
    const managers = window.__paneManagers
    const manager =
      (store?.activeTabId ? managers?.get(store.activeTabId) : undefined) ??
      (managers ? [...managers.values()][0] : undefined)
    const pane = manager?.getActivePane?.() ?? manager?.getPanes?.()[0]
    if (!pane) {
      throw new Error('No active terminal pane available for typing probe')
    }
    pane.terminal.focus()
  })

  // Unmeasured warm-up primes JIT, PTY input queues, and xterm render state before sampling.
  if (warmupKeys > 0) {
    await sendSyntheticKeyBurst(app, { windowKey, keys: warmupKeys, gapMs, flushLineAtEnd: true })
  }

  const repeatResults: TypingLatencyRepeat[] = []
  for (let repeat = 0; repeat < repeatCount; repeat += 1) {
    await page.evaluate(() => {
      const store = window.__store?.getState()
      const managers = window.__paneManagers
      const manager =
        (store?.activeTabId ? managers?.get(store.activeTabId) : undefined) ??
        (managers ? [...managers.values()][0] : undefined)
      const pane = manager?.getActivePane?.() ?? manager?.getPanes?.()[0]
      if (!pane) {
        throw new Error('No active terminal pane available for typing probe')
      }
      const terminal = pane.terminal
      terminal.focus()
      const probe: TypingProbeState = { samples: [], pending: null, cleanup: () => {} }
      const onKeyDown = (event: KeyboardEvent): void => {
        if (event.key.length !== 1) {
          return
        }
        // ast-grep-ignore: test-no-wall-clock -- Measures real keydown-to-xterm-render latency against the 16 ms budget.
        const now = performance.now()
        const age = Math.max(0, now - event.timeStamp)
        probe.pending = {
          t: now - age,
          cx: terminal.buffer.active.cursorX,
          cy: terminal.buffer.active.cursorY
        }
      }
      document.addEventListener('keydown', onKeyDown, true)
      const writeSub = terminal.onWriteParsed(() => {
        const pending = probe.pending
        if (!pending || pending.parsedAt !== undefined) {
          return
        }
        const buffer = terminal.buffer.active
        if (buffer.cursorX !== pending.cx || buffer.cursorY !== pending.cy) {
          // ast-grep-ignore: test-no-wall-clock -- Stamps xterm parse completion for echo latency breakdown.
          pending.parsedAt = performance.now()
        }
      })
      const renderSub = terminal.onRender(() => {
        const pending = probe.pending
        if (!pending) {
          return
        }
        const buffer = terminal.buffer.active
        if (buffer.cursorX !== pending.cx || buffer.cursorY !== pending.cy) {
          // ast-grep-ignore: test-no-wall-clock -- Stamps xterm render completion for echo latency budget.
          const drawnAt = performance.now()
          probe.samples.push([drawnAt - pending.t, (pending.parsedAt ?? drawnAt) - pending.t])
          probe.pending = null
        }
      })
      probe.cleanup = () => {
        document.removeEventListener('keydown', onKeyDown, true)
        writeSub.dispose()
        renderSub.dispose()
      }
      window.__mwBudgetTyping = probe
    })

    await sendSyntheticKeyBurst(app, {
      windowKey,
      keys,
      gapMs,
      returnEvery: 40,
      flushLineAtEnd: repeat < repeatCount - 1
    })

    const samples = await page.evaluate(() => {
      const probe = window.__mwBudgetTyping
      if (!probe) {
        throw new Error('Typing probe was not installed')
      }
      probe.cleanup()
      delete window.__mwBudgetTyping
      return probe.samples
    })
    repeatResults.push(summarizeTypingSamples(samples))
  }
  return summarizeTypingRepeats(repeatResults)
}

export function buildFillThenCatCommand(rows: number): string {
  return `awk -v n=${rows} 'BEGIN { for (i = 1; i <= n; i++) printf "\\033[2m%6d\\033[0m \\033[3%dmscrollback row with agent text %d\\033[0m\\r\\n", i, 1 + i % 6, i }'; exec cat`
}

export function buildStormOutputCommand(
  bytesPerSecond: number,
  seconds: number,
  pidFile?: string
): string {
  const writePid = pidFile
    ? `require('node:fs').writeFileSync(${JSON.stringify(pidFile)},String(process.pid));`
    : ''
  const script = [
    writePid,
    `const rate=${bytesPerSecond},endAt=Date.now()+${seconds}*1000,tick=20;`,
    `const spin=['⠋','⠙','⠹','⠸','⠼','⠴','⠦','⠧','⠇','⠏'];`,
    `let line=0,step=0,owed=0;`,
    `const t=setInterval(()=>{if(Date.now()>endAt){clearInterval(t);return;}`,
    `owed+=(rate*tick)/1000;let out='';`,
    `while(out.length<owed){step++;if(step%40===0)out+='\\x1b]0;agent '+spin[step%10]+' '+step+'\\x07';`,
    `out+=step%5===0?'\\r\\x1b[2K'+spin[step%10]+' working '+step+'\\r\\n':'\\x1b[2m'+String(++line).padStart(6)+'\\x1b[0m \\x1b[3'+(1+line%6)+'mstream line '+line+'\\x1b[0m\\r\\n';}`,
    `owed-=out.length;process.stdout.write(out);},tick);`
  ].join('')
  return `${JSON.stringify(process.execPath)} -e ${JSON.stringify(script)}`
}
