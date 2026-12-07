import type { ElectronApplication } from '@stablyai/playwright-test'

export type MainLagSummary = {
  readonly p50: number
  readonly p95: number
  readonly p99: number
  readonly max: number
}

export type TypingLatencyRepeat = {
  readonly count: number
  readonly p50: number
  readonly p95: number
  readonly p99: number
  readonly max: number
  readonly echoParsedP95: number
}

export type TypingLatencySummary = TypingLatencyRepeat & {
  readonly repeats?: readonly TypingLatencyRepeat[]
}

const round1 = (value: number): number => Math.round(value * 10) / 10

export function percentile(values: readonly number[], q: number): number {
  if (values.length === 0) {
    return 0
  }
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.floor(q * sorted.length))
  return round1(sorted[index]!)
}

export function medianNumber(values: readonly number[]): number {
  if (values.length === 0) {
    return 0
  }
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? round1(sorted[mid]!)
    : round1((sorted[mid - 1]! + sorted[mid]!) / 2)
}

export function medianMainLag(samples: readonly MainLagSummary[]): MainLagSummary {
  return {
    p50: medianNumber(samples.map((s) => s.p50)),
    p95: medianNumber(samples.map((s) => s.p95)),
    p99: medianNumber(samples.map((s) => s.p99)),
    max: medianNumber(samples.map((s) => s.max))
  }
}

export function summarizeTypingSamples(samples: readonly [number, number][]): TypingLatencyRepeat {
  const drawn = samples.map((entry) => entry[0])
  const parsed = samples.map((entry) => entry[1])
  return {
    count: samples.length,
    p50: percentile(drawn, 0.5),
    p95: percentile(drawn, 0.95),
    p99: percentile(drawn, 0.99),
    max: percentile(drawn, 1),
    echoParsedP95: percentile(parsed, 0.95)
  }
}

export function summarizeTypingRepeats(
  repeats: readonly TypingLatencyRepeat[]
): TypingLatencySummary {
  return {
    count: Math.round(medianNumber(repeats.map((r) => r.count))),
    p50: medianNumber(repeats.map((r) => r.p50)),
    p95: medianNumber(repeats.map((r) => r.p95)),
    p99: medianNumber(repeats.map((r) => r.p99)),
    max: medianNumber(repeats.map((r) => r.max)),
    echoParsedP95: medianNumber(repeats.map((r) => r.echoParsedP95)),
    repeats
  }
}

export async function sendSyntheticKeyBurst(
  app: ElectronApplication,
  params: {
    readonly windowKey: string
    readonly keys: number
    readonly gapMs: number
    readonly returnEvery?: number
    readonly flushLineAtEnd?: boolean
  }
): Promise<void> {
  await app.evaluate(async ({ BrowserWindow }, args) => {
    const all = BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed())
    let target: Electron.BrowserWindow | null = null
    for (const win of all) {
      const key = await win.webContents
        .executeJavaScript('window.api?.ownership?.windowKey ?? "main"')
        .catch(() => null)
      if (key === args.windowKey) {
        target = win
        break
      }
    }
    if (!target) {
      throw new Error(`No BrowserWindow found for windowKey=${args.windowKey}`)
    }
    const wc = target.webContents
    const letters = 'abcdefghijklmnopqrstuvwxyz'
    const pause = (ms: number): Promise<void> =>
      // ast-grep-ignore: test-no-real-time-wait -- Paces synthetic keystrokes to measure realistic typing cadence.
      new Promise((resolve) => setTimeout(resolve, ms))
    const sendReturn = (): void => {
      wc.sendInputEvent({ type: 'keyDown', keyCode: 'Return' })
      wc.sendInputEvent({ type: 'char', keyCode: '\r' })
      wc.sendInputEvent({ type: 'keyUp', keyCode: 'Return' })
    }
    for (let i = 0; i < args.keys; i += 1) {
      const ch = letters[i % letters.length]!
      wc.sendInputEvent({ type: 'keyDown', keyCode: ch })
      wc.sendInputEvent({ type: 'char', keyCode: ch })
      wc.sendInputEvent({ type: 'keyUp', keyCode: ch })
      if (args.returnEvery && (i + 1) % args.returnEvery === 0) {
        await pause(args.gapMs)
        sendReturn()
      }
      await pause(args.gapMs)
    }
    if (args.flushLineAtEnd) {
      sendReturn()
    }
    await pause(300)
  }, params)
}
