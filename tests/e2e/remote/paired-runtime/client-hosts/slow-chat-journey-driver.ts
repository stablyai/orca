// Shared E2E journey helpers for slow paired Home Chat Electron specs.
import { appendFileSync, mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, type Page, type TestInfo } from '@stablyai/playwright-test'
import { launchPairedElectronClient, type PairedElectronClient } from './paired-electron-client'
import { startSlowChatHost, type SlowChatHost, type SubscribeGate } from './slow-chat-host'
import * as obs from './slow-chat-observer'

export function buildFixedSeedTimetables() {
  const r = obs.mulberry32(2789)
  return [
    {
      name: 'seed-2789-early-current-out-of-order-pages',
      selectHoldMs: 250 + Math.floor(r() * 150),
      currentDelayMs: 650 + Math.floor(r() * 200),
      pageDelaysMs: [450, 900, 350] as const
    },
    {
      name: 'seed-2789-late-current-staggered-pages',
      selectHoldMs: 280 + Math.floor(r() * 150),
      currentDelayMs: 950 + Math.floor(r() * 250),
      pageDelaysMs: [650, 350, 500] as const
    }
  ]
}

const writeNdjson = (envKey: string, row: Record<string, unknown>): void => {
  const out = process.env[envKey]
  if (out) {
    mkdirSync(path.dirname(out), { recursive: true })
    appendFileSync(out, `${JSON.stringify(row)}\n`)
  }
}
export const recordSummary = (check: string, payload: Record<string, unknown>) =>
  writeNdjson('ORCA_E2E_SLOW_CHAT_SUMMARY_PATH', { check, ...payload })
export const recordFrames = (check: string, frames: readonly obs.TranscriptFrame[]) =>
  writeNdjson('ORCA_E2E_SLOW_CHAT_FRAMES_PATH', { check, frames })
export const latestFrame = (p: Page) =>
  p.evaluate(() => window.__slowChatObserverLatest?.() ?? null)
export const mustPoll = (fn: () => Promise<boolean> | boolean, timeout = 10_000) =>
  expect.poll(fn, { timeout, intervals: [60, 100] }).toBe(true)
export const waitForLoadingSign = (p: Page, timeout = 5_000) =>
  obs.waitObserverFrame(p, 'loading', timeout)
const waitSidebarBotsReady = (p: Page) =>
  mustPoll(
    () =>
      p.evaluate(() => {
        const inRail = (name: string) =>
          [...document.querySelectorAll<HTMLElement>('*')].some(
            (e) =>
              !e.children.length &&
              e.textContent?.trim() === name &&
              e.getBoundingClientRect().left < 320 &&
              e.getBoundingClientRect().width > 0
          )
        return document.readyState === 'complete' && inRail('Atlas') && inRail('Notebook')
      }),
    30_000
  )

export async function bootSlowChatJourney(testInfo: TestInfo, label = 'SlowChatLab') {
  const tempRoot =
    process.env.ORCA_E2E_SLOW_CHAT_TEMP_ROOT ||
    (process.platform === 'linux'
      ? path.join(os.homedir(), '.cache', 'orca-slow-chat-e2e')
      : os.tmpdir())
  mkdirSync(tempRoot, { recursive: true })
  const host = await startSlowChatHost({
    baseDir: tempRoot,
    bytesPerSecond: 350_000,
    oneWayLatencyMs: 110
  })
  let client: PairedElectronClient | null = null
  try {
    client = await launchPairedElectronClient({ pairingUrl: host.pairingUrl }, testInfo, label, {
      extraEnv: { ORCA_BACKGROUND_LAUNCH: '1', TMPDIR: tempRoot }
    })
    await obs.enableUnthrottledRendererSampling(client.app)
    await client.page.setViewportSize({ width: 1140, height: 970 })
    await waitSidebarBotsReady(client.page)
    await warmAtlasNineUpdateTail(host, client.page)
    return { host, client, tempRoot }
  } catch (error) {
    await client?.dispose().catch(() => undefined)
    await host.dispose().catch(() => undefined)
    throw error
  }
}

export async function reloadReady(client: PairedElectronClient): Promise<void> {
  await client.page.reload()
  await client.page.waitForFunction(
    (envId) => {
      const s = window.__store?.getState()
      return s?.workspaceSessionReady === true && s.settings?.activeRuntimeEnvironmentId === envId
    },
    client.environmentId,
    { timeout: 30_000 }
  )
  await obs.enableUnthrottledRendererSampling(client.app)
  await waitSidebarBotsReady(client.page)
}

export const switchToNotebookSettled = async (page: Page): Promise<void> => {
  await obs.clickSidebarBot(page, 'Notebook')
  await mustPoll(
    async () => (await page.locator('[data-native-chat-bot-fold-count]:visible').count()) === 0
  )
}

export const openAtlasGated = async (
  host: SlowChatHost,
  page: Page,
  observe = true,
  gateTailHistory = false,
  useRealHostSizing = false
): Promise<SubscribeGate> => {
  host.setPolicy({
    gated: true,
    gateTailHistory,
    includeWorkerDockOnCurrent: false,
    useRealHostSizing
  })
  const prior = host.events.filter((e) => e.event === 'subscribe.open').length
  const sub = host.waitForSubscribe(
    (g) => g.sessionId === host.atlasSessionId && g.id > prior,
    20_000
  )
  await (observe
    ? obs.startTranscriptObserver(page, { clickSidebarBot: 'Atlas' })
    : obs.clickSidebarBot(page, 'Atlas'))
  return sub
}

export async function finishSlowOpen(
  host: SlowChatHost,
  page: Page,
  subGate: SubscribeGate,
  opts: {
    priorHist: number
    scenarioName: string
    delaysMs: readonly number[]
    matchSegment: boolean
    checks?: readonly obs.SlowChatOpenCheck[]
    frameTag?: string
  }
) {
  const preCurrentMs = (await latestFrame(page))?.ms ?? 0
  subGate.emitCurrent({ withWorkerDock: false })
  const seen = new Set<number>()
  let releasedOlderPages = 0
  for (const [i, delayMs] of opts.delaysMs.entries()) {
    const gate = await host
      .waitForHistory(
        (g) =>
          g.sessionId === host.atlasSessionId &&
          g.direction === 'before' &&
          g.id > opts.priorHist &&
          !seen.has(g.id) &&
          (!opts.matchSegment || g.segment === i + 1),
        opts.matchSegment ? 4_000 : 2_000
      )
      .catch(() => null)
    if (!gate) {
      break
    }
    seen.add(gate.id)
    await obs.observeRendererWindow(page, delayMs)
    gate.release()
    releasedOlderPages += 1
  }
  await obs.observeRendererWindow(page, 250)
  const openSettledMs = (await latestFrame(page))?.ms ?? 0
  subGate.emitDelta()
  expect(await obs.waitObserverFrame(page, 'needsYouRow', 10_000)).toBe(true)
  const captured = await obs.stopTranscriptObserver(page)
  if (opts.frameTag) {
    recordFrames(opts.frameTag, captured)
  }
  const ev = obs.evaluateSlowChatOpen(captured, {
    scenarioName: opts.scenarioName,
    preCurrentMs,
    openSettledMs,
    checks: opts.checks
  })
  await switchToNotebookSettled(page)
  return { releasedOlderPages, preCurrentMs, openSettledMs, ...ev }
}

export async function warmAtlasNineUpdateTail(host: SlowChatHost, page: Page): Promise<void> {
  const warmSub = await openAtlasGated(host, page, false)
  await mustPoll(
    () =>
      page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('[data-native-chat-bot-fold-count]')].some(
          (e) => Number.parseInt(e.textContent ?? '', 10) === 9
        )
      ),
    20_000
  )
  warmSub.emitCurrent({ withWorkerDock: false })
  await switchToNotebookSettled(page)
  host.releaseAllPending()
}

export const hasFullOffscreenTranscript = (page: Page): Promise<boolean> =>
  page.evaluate(() => {
    const total = [
      ...document.querySelectorAll<HTMLElement>('[data-native-chat-bot-fold-count]')
    ].reduce((s, e) => s + (Number.parseInt(e.textContent ?? '', 10) || 0), 0)
    const sc = [...document.querySelectorAll<HTMLElement>('[data-native-chat-scroll]')].find(
      (e) => e.getBoundingClientRect().height > 0
    )
    return Boolean(total >= 61 && sc && sc.scrollHeight > sc.clientHeight + 200)
  })

export async function warmFullTranscript(host: SlowChatHost, client: PairedElectronClient) {
  await reloadReady(client)
  host.setPolicy({ gated: false, includeWorkerDockOnCurrent: false, useRealHostSizing: false })
  await obs.clickSidebarBot(client.page, 'Atlas')
  await mustPoll(() => hasFullOffscreenTranscript(client.page), 20_000)
  await switchToNotebookSettled(client.page)
}

export const selectVisibleRow = async (page: Page, holdMs: number): Promise<boolean> => {
  const ok = await page.evaluate(() => {
    const sel = '[data-native-chat-bot-fold-count], [data-native-chat-row-key]'
    const hit = [...document.querySelectorAll<HTMLElement>(sel)].find((el) => {
      const row =
        el.closest('[data-native-chat-row-key], [data-native-chat-transcript-column]') ?? el
      const [s, r] = [getComputedStyle(row), el.getBoundingClientRect()]
      return (
        !row.closest('[inert], [aria-hidden="true"], [data-native-chat-concealed="true"]') &&
        s.visibility !== 'hidden' &&
        Number.parseFloat(s.opacity) >= 0.05 &&
        r.width > 0 &&
        r.height > 0 &&
        Boolean(el.textContent?.trim())
      )
    })
    if (!hit) {
      return false
    }
    const range = document.createRange()
    range.selectNodeContents(hit)
    window.getSelection()?.removeAllRanges()
    window.getSelection()?.addRange(range)
    return true
  })
  if (ok) {
    await obs.observeRendererWindow(page, holdMs)
    await page.evaluate(() => window.getSelection()?.removeAllRanges())
  }
  return ok
}

export const probeTenRowHistory = (page: Page, selector: string, sessionId: string) =>
  page.evaluate(
    async ([s, sid]) => {
      const t0 = performance.now()
      const res = await window.api.runtimeEnvironments.call({
        selector: s,
        method: 'agentSession.history',
        params: { sessionId: sid, direction: 'tail', limit: 10 },
        timeoutMs: 30_000
      })
      const p = res.ok && res.result && typeof res.result === 'object' ? res.result : null
      const pg = p && 'page' in p && p.page && typeof p.page === 'object' ? p.page : null
      return {
        ok: Boolean(res.ok && p && 'ok' in p && p.ok === true),
        elapsedMs: Math.round(performance.now() - t0),
        rows: pg && 'items' in pg && Array.isArray(pg.items) ? pg.items.length : 0
      }
    },
    [selector, sessionId] as const
  )
