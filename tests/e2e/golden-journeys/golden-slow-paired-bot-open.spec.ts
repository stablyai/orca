/**
 * Required Electron journey for slow paired Home Chat opening (Item 2789 / STA-41782).
 * Exercises the real paired OrcaRuntimeRpcServer + Electron renderer over a loopback shaped proxy
 * with zero source patches and zero shipping hooks.
 */
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, type Page } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import {
  launchPairedElectronClient,
  type PairedElectronClient
} from '../remote/paired-runtime/client-hosts/paired-electron-client'
import {
  startSlowChatHost,
  type SlowChatHost
} from '../remote/paired-runtime/client-hosts/slow-chat-host'
import {
  analyzeLoadingSign,
  mulberry32,
  observeRendererWindow,
  startTranscriptObserver,
  stopTranscriptObserver
} from '../remote/paired-runtime/client-hosts/slow-chat-observer'

const VIEWPORT = { width: 1140, height: 970 } as const
const MAX_BLANK_GAP_PX = 80
const MIN_LOADING_DWELL_MS = 400
// 512 KiB in-flight upload window at 350 KB/s (~1,463 ms) + 220 ms RTT headroom; fails ~4,000 ms on main.
const SHAPED_READ_OVERHEAD_BUDGET_MS = 1_800
const FAST_BASELINE_BUDGET_MS = 2_000
const REAL_DIAL_TIMEOUT_MIN_MS = 14_500

function recordSummary(name: string, payload: Record<string, unknown>): void {
  const outPath = process.env.ORCA_E2E_SLOW_CHAT_SUMMARY_PATH
  if (!outPath) {
    return
  }
  mkdirSync(path.dirname(outPath), { recursive: true })
  appendFileSync(outPath, `${JSON.stringify({ check: name, ...payload })}\n`)
}

async function dismissFeatureTips(page: Page): Promise<void> {
  await page.evaluate(() => {
    for (const button of document.querySelectorAll('button')) {
      if (['Not now', 'Got it'].includes(button.innerText.trim())) {
        button.click()
      }
    }
  })
}

async function clickSidebarBot(page: Page, name: string): Promise<void> {
  const item = page.getByText(name, { exact: true }).filter({ visible: true }).first()
  await item.waitFor({ timeout: 20_000 })
  await item.scrollIntoViewIfNeeded()
  await item.evaluate((el) => {
    if (el instanceof HTMLElement) {
      el.click()
    }
  })
}

async function probeTenRowHistory(
  page: Page,
  environmentId: string,
  sessionId: string
): Promise<{ ok: boolean; elapsedMs: number; rows: number }> {
  return page.evaluate(
    async ({ envId, sid }) => {
      const started = performance.now()
      const res = await window.api.runtimeEnvironments.call({
        selector: envId,
        method: 'agentSession.history',
        params: { sessionId: sid, direction: 'tail', limit: 10 },
        timeoutMs: 30_000
      })
      const elapsedMs = Math.round(performance.now() - started)
      const payload = res.ok && res.result && typeof res.result === 'object' ? res.result : null
      const pageObj =
        payload && 'page' in payload && payload.page && typeof payload.page === 'object'
          ? payload.page
          : null
      const items =
        pageObj && 'items' in pageObj && Array.isArray(pageObj.items) ? pageObj.items : []
      return {
        ok: Boolean(res.ok && payload && 'ok' in payload && payload.ok === true),
        elapsedMs,
        rows: items.length
      }
    },
    { envId: environmentId, sid: sessionId }
  )
}

async function selectAndClearFoldCount(page: Page, holdMs: number): Promise<void> {
  const selected = await page.evaluate(() => {
    const target = Array.from(
      document.querySelectorAll<HTMLElement>('[data-native-chat-bot-fold-count]')
    ).find((el) => el.getBoundingClientRect().height > 0)
    if (!target) {
      return false
    }
    const range = new Range()
    range.selectNodeContents(target)
    getSelection()?.removeAllRanges()
    getSelection()?.addRange(range)
    return !(getSelection()?.isCollapsed ?? true)
  })
  expect(selected, 'expected visible fold count row to select').toBe(true)
  // Real user selection dwell needed to test whether selection restarts the 400ms reveal timer.
  await observeRendererWindow(page, holdMs)
  await page.evaluate(() => getSelection()?.removeAllRanges())
}

async function warmAtlasNineUpdateTail(host: SlowChatHost, page: Page): Promise<void> {
  // Hold older-history `before` requests during warmup so Atlas retains only its 9-update tail on return.
  host.setPolicy({ gated: true, gateTailHistory: false, includeWorkerDockOnCurrent: false })
  const priorSub = host.events.filter((e) => e.event === 'subscribe.open').length
  const subPromise = host.waitForSubscribe(
    (g) => g.sessionId === host.atlasSessionId && g.id > priorSub,
    20_000
  )
  await clickSidebarBot(page, 'Atlas')
  const sub = await subPromise
  sub.emitCurrent({ withWorkerDock: false })
  const fold = page.locator('[data-native-chat-bot-fold-count]:visible').first()
  await fold.waitFor({ timeout: 25_000 })
  await expect(fold).toContainText('9')

  await clickSidebarBot(page, 'Notebook')
  await fold.waitFor({ state: 'hidden', timeout: 15_000 })
  // Discard any gated older-history requests started during warmup after leaving Atlas.
  host.releaseAllPending()
  await dismissFeatureTips(page)
}

test.describe('slow paired Home Chat open', () => {
  test.describe.configure({ retries: 0 })
  let host: SlowChatHost
  let client: PairedElectronClient

  test.beforeAll(async ({ testRepoPath: _unused }, testInfo) => {
    void _unused
    // Full paired host startup + Electron cold boot + initial bot warm-up.
    testInfo.setTimeout(180_000)
    host = await startSlowChatHost({
      baseDir: process.env.ORCA_E2E_SLOW_CHAT_DIR
    })
    client = await launchPairedElectronClient(
      { pairingUrl: host.pairingUrl },
      testInfo,
      'SlowChatLab'
    )
    await client.page.setViewportSize(VIEWPORT)
    await dismissFeatureTips(client.page)
    await warmAtlasNineUpdateTail(host, client.page)
  })

  test.afterEach(async () => {
    host?.proxy.setShaping(false)
    host?.setPolicy({ gated: false, includeWorkerDockOnCurrent: false })
    host?.releaseAllPending()
    if (client) {
      await stopTranscriptObserver(client.page).catch(() => undefined)
      await clickSidebarBot(client.page, 'Notebook').catch(() => undefined)
    }
  })

  test.afterAll(async () => {
    host?.releaseAllPending()
    await client?.dispose()
    await host?.dispose()
  })

  test('Check 1, 2 (selection & spacing), 3, 4, 6 across fixed-seed multi-timetable scenarios', async () => {
    // Exercises two deterministic timetables (early current + out-of-order pages, late current + older pages).
    test.setTimeout(120_000)
    const rand = mulberry32(2789)
    const timetables = [
      {
        name: 'seed-2789-early-current-out-of-order-pages',
        currentDelayMs: 1_500 + Math.round(rand() * 300),
        selectAtMs: 600,
        selectHoldMs: 550,
        pageReleaseOrder: [1, 2, 3] as const,
        pageDelaysMs: [450, 400, 400] as const
      },
      {
        name: 'seed-2789-late-current-staggered-pages',
        currentDelayMs: 2_200 + Math.round(rand() * 400),
        selectAtMs: 700,
        selectHoldMs: 500,
        pageReleaseOrder: [1, 2, 3] as const,
        pageDelaysMs: [650, 350, 500] as const
      }
    ]

    const violations: string[] = []
    const scenarioSummaries: Record<string, unknown>[] = []

    for (let scenarioIdx = 0; scenarioIdx < timetables.length; scenarioIdx += 1) {
      const scenario = timetables[scenarioIdx]!
      if (scenarioIdx > 0) {
        // Reload renderer between timetables so every timetable starts from the clean 9-update warm tail.
        await client.page.reload()
        await client.page.waitForFunction(
          () => window.__store?.getState().workspaceSessionReady === true,
          null,
          { timeout: 30_000 }
        )
        await warmAtlasNineUpdateTail(host, client.page)
      }
      host.setPolicy({ gated: true, gateTailHistory: false, includeWorkerDockOnCurrent: false })
      const priorSubCount = host.events.filter((e) => e.event === 'subscribe.open').length
      const priorHistCount = host.events.filter((e) => e.event === 'history.request').length

      await startTranscriptObserver(client.page)
      const subPromise = host.waitForSubscribe(
        (gate) => gate.sessionId === host.atlasSessionId && gate.id > priorSubCount,
        20_000
      )
      await clickSidebarBot(client.page, 'Atlas')
      const subGate = await subPromise

      // Wait until the real loading sign appears (when the build renders one), then select and deselect while waiting.
      await expect
        .poll(
          () =>
            client.page.evaluate(
              () => (window.__slowChatObserverLatest?.()?.loadingLabels.length ?? 0) > 0
            ),
          { timeout: 5_000, intervals: [25, 50, 100] }
        )
        .toBe(true)
        .catch(() => undefined)
      await selectAndClearFoldCount(client.page, scenario.selectHoldMs)

      // Allow the reveal timer to fire again after deselection so any flash-back on main is captured before current.
      await expect
        .poll(
          () =>
            client.page.evaluate(
              () => (window.__slowChatObserverLatest?.()?.loadingLabels.length ?? 0) > 0
            ),
          { timeout: 6_000, intervals: [50, 100] }
        )
        .toBe(true)
        .catch(() => undefined)
      await observeRendererWindow(client.page, Math.min(400, scenario.currentDelayMs))

      const preCurrentMs = await client.page.evaluate(
        () => window.__slowChatObserverLatest?.()?.ms ?? 0
      )
      subGate.emitCurrent({ withWorkerDock: false })

      // Release older-history pages as the renderer requests them under the scenario's delays.
      let released = 0
      for (let i = 0; i < scenario.pageReleaseOrder.length; i += 1) {
        const seg = scenario.pageReleaseOrder[i]!
        const maybeGate = await host
          .waitForHistory(
            (gate) =>
              gate.sessionId === host.atlasSessionId &&
              gate.direction === 'before' &&
              gate.segment === seg &&
              gate.id > priorHistCount,
            4_000
          )
          .catch(() => null)
        if (!maybeGate) {
          break
        }
        await observeRendererWindow(client.page, scenario.pageDelaysMs[i]!)
        maybeGate.release()
        released += 1
      }

      subGate.emitDelta()
      await expect
        .poll(
          () =>
            client.page.evaluate(
              () => window.__slowChatObserverLatest?.()?.needsYouRowVisible ?? false
            ),
          { timeout: 10_000 }
        )
        .toBe(true)

      const frames = await stopTranscriptObserver(client.page)
      const transcriptFrames = frames.filter((f) => f.hasTranscript)
      const preCurrentFrames = transcriptFrames.filter((f) => f.ms <= preCurrentMs)
      const peakGapAnywhere = Math.max(...preCurrentFrames.map((f) => f.maxGapAnywhere), 0)
      const peakTopGap = Math.max(...preCurrentFrames.map((f) => f.topGap), 0)
      const peakBottomGap = Math.max(...preCurrentFrames.map((f) => f.bottomGap), 0)
      const peakMiddleGap = Math.max(...preCurrentFrames.map((f) => f.middleGap), 0)

      const loading = analyzeLoadingSign(frames, preCurrentMs)
      const sawEarlierLabel = transcriptFrames.some((f) =>
        f.loadingLabels.some((label) => /earlier/i.test(label))
      )
      const mutatedFoldCounts = [9, 48, 61, 62].filter((n) =>
        transcriptFrames.some((f) => f.foldCounts.includes(n))
      )
      const sixFailureFrame = transcriptFrames.find(
        (f) => new Set(f.scheduledFailureKeys).size >= 6
      )
      const zeroFailureBeforeSix =
        sixFailureFrame !== undefined &&
        transcriptFrames.some(
          (f) => f.ms < sixFailureFrame.ms && f.scheduledFailureKeys.length === 0
        )

      scenarioSummaries.push({
        scenario: scenario.name,
        frames: frames.length,
        releasedOlderPages: released,
        peakGapAnywhere,
        peakTopGap,
        peakBottomGap,
        peakMiddleGap,
        loading,
        mutatedFoldCounts,
        sawEarlierLabel,
        sixFailuresDumpedMidOpen: zeroFailureBeforeSix
      })

      if (peakGapAnywhere > MAX_BLANK_GAP_PX) {
        violations.push(
          `[${scenario.name}] Check 1: blank gap ${peakGapAnywhere}px (top=${peakTopGap}, mid=${peakMiddleGap}, bot=${peakBottomGap}) > ${MAX_BLANK_GAP_PX}px`
        )
      }
      if (loading.maxSimultaneousLabels > 1) {
        violations.push(
          `[${scenario.name}] Check 2: ${loading.maxSimultaneousLabels} simultaneous loading signs`
        )
      }
      if (loading.minSpacingPx !== null && loading.minSpacingPx < 0) {
        violations.push(
          `[${scenario.name}] Check 2: negative latest-loading spacing ${loading.minSpacingPx}px`
        )
      }
      if (loading.flashCount > 0) {
        violations.push(
          `[${scenario.name}] Check 2 (selection): loading sign flashed ${loading.flashCount} time(s), episodes=${JSON.stringify(loading.episodes)}`
        )
      }
      if (
        loading.minCompletedDwellMs !== null &&
        loading.minCompletedDwellMs < MIN_LOADING_DWELL_MS
      ) {
        violations.push(
          `[${scenario.name}] Check 2: loading sign dwell ${loading.minCompletedDwellMs}ms < ${MIN_LOADING_DWELL_MS}ms`
        )
      }
      if (mutatedFoldCounts.length >= 2) {
        violations.push(
          `[${scenario.name}] Check 3: visible fold count mutated across ${mutatedFoldCounts.join(' -> ')}`
        )
      }
      if (sawEarlierLabel) {
        violations.push(
          `[${scenario.name}] Check 4: "Loading earlier messages" appeared during initial open`
        )
      }
      if (zeroFailureBeforeSix) {
        violations.push(
          `[${scenario.name}] Check 6: sudden mid-open dump of 6 historical scheduled failures at ${sixFailureFrame!.ms}ms`
        )
      }

      // Park back on Notebook before the next timetable.
      await clickSidebarBot(client.page, 'Notebook')
      await expect
        .poll(() => client.page.locator('[data-native-chat-bot-fold-count]:visible').count(), {
          timeout: 10_000
        })
        .toBe(0)
    }

    recordSummary('checks-1-2sel-3-4-6', { scenarios: scenarioSummaries, violations })
    expect(violations, violations.join('\n')).toEqual([])
  })

  test('Check 2 (non-selection triggers): fast settle, reconnect dip, hide/show pane, Needs you pill', async () => {
    // Runs all four non-selection flash triggers sequentially against real waiting states.
    test.setTimeout(120_000)
    const violations: string[] = []
    const triggerResults: Record<string, unknown> = {}

    // Trigger A: Fast settle right after 400ms reveal threshold (~460ms).
    {
      host.setPolicy({ gated: true, includeWorkerDockOnCurrent: false })
      const priorSub = host.events.filter((e) => e.event === 'subscribe.open').length
      await startTranscriptObserver(client.page)
      const subPromise = host.waitForSubscribe(
        (g) => g.sessionId === host.atlasSessionId && g.id > priorSub,
        15_000
      )
      await clickSidebarBot(client.page, 'Atlas')
      const sub = await subPromise
      await expect
        .poll(
          () =>
            client.page.evaluate(
              () => (window.__slowChatObserverLatest?.()?.loadingLabels.length ?? 0) > 0
            ),
          { timeout: 5_000, intervals: [20, 30, 50] }
        )
        .toBe(true)
      // Release current immediately right after reveal (~420-480ms) so missing minimum dwell flashes off.
      sub.emitCurrent({ withWorkerDock: false })
      await observeRendererWindow(client.page, 600)
      const frames = await stopTranscriptObserver(client.page)
      const summary = analyzeLoadingSign(frames)
      triggerResults.fastSettle = summary
      if (summary.minSpacingPx !== null && summary.minSpacingPx < 0) {
        violations.push(
          `Check 2 (fast settle): negative latest-loading spacing ${summary.minSpacingPx}px`
        )
      }
      if (
        summary.minCompletedDwellMs !== null &&
        summary.minCompletedDwellMs < MIN_LOADING_DWELL_MS
      ) {
        violations.push(
          `Check 2 (fast settle ~450ms): dwell ${summary.minCompletedDwellMs}ms < ${MIN_LOADING_DWELL_MS}ms`
        )
      }
      await clickSidebarBot(client.page, 'Notebook')
    }

    // Trigger B: Brief reconnect dip while still waiting.
    {
      host.setPolicy({ gated: true, includeWorkerDockOnCurrent: false })
      const priorSub = host.events.filter((e) => e.event === 'subscribe.open').length
      await startTranscriptObserver(client.page)
      const sub1Promise = host.waitForSubscribe(
        (g) => g.sessionId === host.atlasSessionId && g.id > priorSub,
        15_000
      )
      await clickSidebarBot(client.page, 'Atlas')
      const sub1 = await sub1Promise
      await expect
        .poll(
          () =>
            client.page.evaluate(
              () => (window.__slowChatObserverLatest?.()?.loadingLabels.length ?? 0) > 0
            ),
          { timeout: 5_000 }
        )
        .toBe(true)
      const sub2Promise = host.waitForSubscribe(
        (g) => g.sessionId === host.atlasSessionId && g.id > sub1.id,
        15_000
      )
      sub1.disconnect()
      const sub2 = await sub2Promise
      await expect
        .poll(
          () =>
            client.page.evaluate(
              () => (window.__slowChatObserverLatest?.()?.loadingLabels.length ?? 0) > 0
            ),
          { timeout: 6_000, intervals: [50, 100] }
        )
        .toBe(true)
        .catch(() => undefined)
      await observeRendererWindow(client.page, 400)
      const frames = await stopTranscriptObserver(client.page)
      const summary = analyzeLoadingSign(frames)
      triggerResults.reconnectDip = summary
      if (summary.flashCount > 0 || summary.completedDwellMs.length > 0) {
        violations.push(
          `Check 2 (reconnect dip): loading sign dropped or flashed while still waiting (episodes=${JSON.stringify(summary.episodes)})`
        )
      }
      sub2.emitCurrent({ withWorkerDock: false })
      await clickSidebarBot(client.page, 'Notebook')
    }

    // Trigger C: Hide and re-show chat pane while waiting (switch away and back).
    {
      host.setPolicy({ gated: true, includeWorkerDockOnCurrent: false })
      const priorSub = host.events.filter((e) => e.event === 'subscribe.open').length
      await startTranscriptObserver(client.page)
      const sub1Promise = host.waitForSubscribe(
        (g) => g.sessionId === host.atlasSessionId && g.id > priorSub,
        15_000
      )
      await clickSidebarBot(client.page, 'Atlas')
      const sub1 = await sub1Promise
      await expect
        .poll(
          () =>
            client.page.evaluate(
              () => (window.__slowChatObserverLatest?.()?.loadingLabels.length ?? 0) > 0
            ),
          { timeout: 5_000 }
        )
        .toBe(true)
      await clickSidebarBot(client.page, 'Notebook')
      await observeRendererWindow(client.page, 200)
      const returnMs = await client.page.evaluate(
        () => window.__slowChatObserverLatest?.()?.ms ?? 0
      )
      const sub2Promise = host.waitForSubscribe(
        (g) => g.sessionId === host.atlasSessionId && g.id > sub1.id,
        15_000
      )
      await clickSidebarBot(client.page, 'Atlas')
      const sub2 = await sub2Promise
      await expect
        .poll(
          () =>
            client.page.evaluate(
              () => (window.__slowChatObserverLatest?.()?.loadingLabels.length ?? 0) > 0
            ),
          { timeout: 5_000, intervals: [25, 50, 100] }
        )
        .toBe(true)
        .catch(() => undefined)
      await observeRendererWindow(client.page, 700)
      const frames = await stopTranscriptObserver(client.page)
      const returnFrames = frames.filter((f) => f.ms >= returnMs)
      const summary = analyzeLoadingSign(returnFrames)
      triggerResults.hideShowPane = summary
      if (summary.maxSimultaneousLabels > 1) {
        violations.push(
          `Check 2 (hide/show pane): ${summary.maxSimultaneousLabels} simultaneous loading signs`
        )
      }
      if (summary.minSpacingPx !== null && summary.minSpacingPx < 0) {
        violations.push(
          `Check 2 (hide/show pane): negative latest-loading spacing ${summary.minSpacingPx}px`
        )
      }
      if (summary.flashCount > 0) {
        violations.push(
          `Check 2 (hide/show pane): loading sign flashed ${summary.flashCount} time(s)`
        )
      }
      if (
        summary.minCompletedDwellMs !== null &&
        summary.minCompletedDwellMs < MIN_LOADING_DWELL_MS
      ) {
        violations.push(
          `Check 2 (hide/show pane): loading sign dwell ${summary.minCompletedDwellMs}ms < ${MIN_LOADING_DWELL_MS}ms`
        )
      }
      sub2.emitCurrent({ withWorkerDock: false })
      await clickSidebarBot(client.page, 'Notebook')
    }

    // Trigger D: "Needs you" pill appearing and disappearing while still waiting.
    {
      // Ensure Atlas has all segments (including the offscreen Needs-you note in segment 3) retained.
      host.setPolicy({ gated: false, includeWorkerDockOnCurrent: false })
      await clickSidebarBot(client.page, 'Atlas')
      await expect
        .poll(
          () =>
            client.page.evaluate(() => {
              const scroller = document.querySelector<HTMLElement>('[data-native-chat-scroll]')
              return (scroller?.scrollHeight ?? 0) > (scroller?.clientHeight ?? 0) + 400
            }),
          { timeout: 15_000 }
        )
        .toBe(true)
      await clickSidebarBot(client.page, 'Notebook')

      host.setPolicy({ gated: true, includeWorkerDockOnCurrent: false })
      const priorSub = host.events.filter((e) => e.event === 'subscribe.open').length
      await startTranscriptObserver(client.page)
      const subPromise = host.waitForSubscribe(
        (g) => g.sessionId === host.atlasSessionId && g.id > priorSub,
        15_000
      )
      await clickSidebarBot(client.page, 'Atlas')
      const sub = await subPromise
      await expect
        .poll(
          () =>
            client.page.evaluate(
              () => (window.__slowChatObserverLatest?.()?.loadingLabels.length ?? 0) > 0
            ),
          { timeout: 5_000 }
        )
        .toBe(true)
      host.setWaitingNeedsYouPill(true)
      const pillShown = await expect
        .poll(
          () =>
            client.page.evaluate(
              () => window.__slowChatObserverLatest?.()?.needsYouPillShown ?? false
            ),
          { timeout: 6_000 }
        )
        .toBe(true)
        .then(() => true)
        .catch(() => false)
      await observeRendererWindow(client.page, 350)
      host.setWaitingNeedsYouPill(false)
      await expect
        .poll(
          () =>
            client.page.evaluate(
              () =>
                !(window.__slowChatObserverLatest?.()?.needsYouPillShown ?? false) &&
                (window.__slowChatObserverLatest?.()?.loadingLabels.length ?? 0) > 0
            ),
          { timeout: 6_000, intervals: [50, 100] }
        )
        .toBe(true)
        .catch(() => undefined)
      await observeRendererWindow(client.page, 300)
      const frames = await stopTranscriptObserver(client.page)
      const summary = analyzeLoadingSign(frames)
      triggerResults.needsYouPill = { pillShown, ...summary }
      if (!pillShown) {
        violations.push(
          'Check 2 (Needs you pill): coverage failed — offscreen Needs you pill never appeared'
        )
      } else if (summary.flashCount > 0) {
        violations.push(
          `Check 2 (Needs you pill): loading sign flashed ${summary.flashCount} time(s)`
        )
      }
      sub.emitCurrent({ withWorkerDock: false })
      await clickSidebarBot(client.page, 'Notebook')
    }

    recordSummary('check-2-non-selection', { triggerResults, violations })
    expect(violations, violations.join('\n')).toEqual([])
  })

  test('Check 5: real 15s pre-auth worker-dock dial timeout retries cleanly to 3 running workers', async () => {
    // Waits out the real 15,000ms dialRemoteRuntimeSubscription startup timer plus 5,000ms retry backoff.
    test.setTimeout(90_000)
    host.setPolicy({ gated: true, includeWorkerDockOnCurrent: false })
    const priorSub = host.events.filter((e) => e.event === 'subscribe.open').length
    const priorDock = host.events.filter((e) => e.event === 'workerDock.subscribe').length

    await startTranscriptObserver(client.page)
    const subPromise = host.waitForSubscribe(
      (g) => g.sessionId === host.atlasSessionId && g.id > priorSub,
      15_000
    )
    await clickSidebarBot(client.page, 'Atlas')
    const sub = await subPromise

    // Arm pre-auth TCP gate right before advertising workerDock so ONLY the fresh worker-dock dial is held.
    const preAuthGatePromise = host.armPreAuthDockGate()
    sub.emitCurrent({ withWorkerDock: true })

    // Concurrent read on the already-open shared control link proves the host is reachable during dock hold.
    const concurrentProbe = await probeTenRowHistory(
      client.page,
      client.environmentId,
      host.atlasSessionId
    )
    expect(
      concurrentProbe.ok,
      'concurrent history probe must succeed while dock dial is held'
    ).toBe(true)

    // Verify the REAL 15,000 ms client dial timeout fired (fail coverage if it never ran!).
    const preAuthObs = await preAuthGatePromise
    expect(
      preAuthObs.timedOutByClient && preAuthObs.heldMs >= REAL_DIAL_TIMEOUT_MIN_MS,
      `real 15,000ms worker-dock dial timeout did not fire: ${JSON.stringify(preAuthObs)}`
    ).toBe(true)

    // Wait for WorkerDockFeed's automatic 5s retry to connect and reach our wrapped handler.
    const retryDockGate = await host.waitForWorkerDock((gate) => gate.attempt > priorDock, 15_000)
    retryDockGate.emitRunningWorkers(3)

    await expect
      .poll(
        () =>
          client.page.evaluate(() =>
            (window.__slowChatObserverLatest?.()?.workerDockText ?? []).join(' ')
          ),
        { timeout: 10_000 }
      )
      .toMatch(/3/)

    const frames = await stopTranscriptObserver(client.page)
    const workerErrorFrame = frames.find((f) => f.workerErrorVisible)
    recordSummary('check-5-worker-dock', {
      preAuthObs,
      concurrentProbe,
      retryAttempt: retryDockGate.attempt,
      workerErrorAtMs: workerErrorFrame?.ms ?? null
    })
    expect(
      workerErrorFrame,
      `Check 5: false "Workers couldn't load" appeared at ${workerErrorFrame?.ms}ms before 5s retry succeeded`
    ).toBeUndefined()

    await clickSidebarBot(client.page, 'Notebook')
  })

  test('Check 7a: small history read stays responsive during 15 MB upload over shaped link', async () => {
    // 15 MB upload over a 350,000 B/s single TCP FIFO link takes ~43s end-to-end.
    test.setTimeout(120_000)
    host.setPolicy({ gated: false, includeWorkerDockOnCurrent: false })
    host.proxy.setShaping(true)

    try {
      const idle = await probeTenRowHistory(client.page, client.environmentId, host.atlasSessionId)
      expect(idle.ok).toBe(true)
      expect(idle.rows).toBeGreaterThan(0)

      const uploadFile = path.join(client.userDataDir, 'slow-chat-15mb-upload.bin')
      writeFileSync(uploadFile, Buffer.alloc(15_000_000, 0x41))
      const bytesBefore = host.proxy.getStats().upstreamBytes

      const uploadStarted = await client.page.evaluate(
        async ({ envId, sid, filePath }) => {
          const envs = await window.api.runtimeEnvironments.list()
          const env = envs.find((entry) => entry.id === envId)
          if (!env?.runtimeId) {
            throw new Error('Paired environment runtimeId unavailable')
          }
          window.__slowChatUploadSentBytes = 0
          const off = window.api.fs.onAgentSessionAttachmentUploadProgress(({ sentBytes }) => {
            window.__slowChatUploadSentBytes = Math.max(
              window.__slowChatUploadSentBytes ?? 0,
              sentBytes
            )
          })
          window.__slowChatUploadPromise = window.api.fs
            .uploadPathsToAgentSessionAttachments({
              environmentId: envId,
              sessionId: sid,
              expectedEnvironmentPairingRevision: env.pairingRevision ?? env.createdAt,
              expectedEnvironmentRuntimeId: env.runtimeId,
              pipelinedChunks: true,
              streamedUpload: true,
              paths: [filePath],
              requestId: 'slow-chat-7a-upload'
            })
            .then((r) => {
              off()
              return {
                uploaded: r.uploaded.length,
                failed: r.failed.length,
                skipped: r.skipped.length
              }
            })
          return true
        },
        { envId: client.environmentId, sid: host.notebookSessionId, filePath: uploadFile }
      )
      expect(uploadStarted).toBe(true)

      await expect
        .poll(() => host.proxy.getStats().upstreamBytes - bytesBefore, { timeout: 15_000 })
        .toBeGreaterThan(500_000)

      const loaded = await probeTenRowHistory(
        client.page,
        client.environmentId,
        host.atlasSessionId
      )
      expect(loaded.ok).toBe(true)
      expect(loaded.rows).toBe(idle.rows)

      const uploadResult = await client.page.evaluate(
        async () => await window.__slowChatUploadPromise
      )
      expect(uploadResult).toEqual({ uploaded: 1, failed: 0, skipped: 0 })

      const overheadMs = loaded.elapsedMs - idle.elapsedMs
      recordSummary('check-7a-upload-hol', {
        idleMs: idle.elapsedMs,
        loadedMs: loaded.elapsedMs,
        overheadMs,
        budgetMs: SHAPED_READ_OVERHEAD_BUDGET_MS,
        proxyStats: host.proxy.getStats(),
        uploadResult
      })
      expect(
        loaded.elapsedMs,
        `Check 7a: small 10-row read took ${loaded.elapsedMs}ms during 15MB upload vs ${idle.elapsedMs}ms idle (+${overheadMs}ms > +${SHAPED_READ_OVERHEAD_BUDGET_MS}ms budget)`
      ).toBeLessThanOrEqual(idle.elapsedMs + SHAPED_READ_OVERHEAD_BUDGET_MS)
    } finally {
      host.proxy.setShaping(false)
    }
  })

  test('Check 7b: fast unshaped paired Home Chat settles within 2s and holds steady for 1s', async () => {
    // Fast unshaped baseline: zero artificial holds, zero upload, full visible transcript + 3 workers.
    test.setTimeout(60_000)
    host.proxy.setShaping(false)
    host.setPolicy({ gated: false, includeWorkerDockOnCurrent: true })

    await clickSidebarBot(client.page, 'Notebook')
    await startTranscriptObserver(client.page)
    const clickedAt = Date.now()
    await clickSidebarBot(client.page, 'Atlas')

    await expect
      .poll(
        () =>
          client.page.evaluate(() => {
            const latest = window.__slowChatObserverLatest?.()
            if (!latest || !latest.hasTranscript) {
              return false
            }
            const hasRows = latest.rowKeys.length > 0 && latest.loadingLabels.length === 0
            const hasWorkers = latest.workerDockText.some((t) => /3/.test(t))
            return hasRows && hasWorkers && !latest.workerErrorVisible
          }),
        {
          timeout: 15_000,
          message: 'Check 7b timed out waiting for visible transcript and 3 running workers'
        }
      )
      .toBe(true)
      .catch(async (error: unknown) => {
        const latest = await client.page.evaluate(() => window.__slowChatObserverLatest?.() ?? null)
        throw new Error(
          `${String(error)}\nlatestFrame=${JSON.stringify(latest)}\nhostEvents=${JSON.stringify(host.events.slice(-15))}`,
          { cause: error }
        )
      })

    const settleMs = Date.now() - clickedAt
    // Hold for 1,000ms after settlement to verify zero late bounce or count drift.
    await observeRendererWindow(client.page, 1_100)
    const frames = await stopTranscriptObserver(client.page)
    const tailFrames = frames.filter((f) => f.hasTranscript && f.ms >= settleMs)
    const last = tailFrames.at(-1)
    const bounced =
      last !== undefined &&
      tailFrames.some(
        (f) =>
          f.loadingLabels.length > 0 ||
          f.workerErrorVisible ||
          Math.abs(f.scrollTop - last.scrollTop) > 3 ||
          f.foldCounts.join(',') !== last.foldCounts.join(',')
      )

    recordSummary('check-7b-fast-baseline', {
      settleMs,
      budgetMs: FAST_BASELINE_BUDGET_MS,
      tailFrames: tailFrames.length,
      bounced
    })
    expect(bounced, 'Check 7b: settled fast baseline bounced during 1s stability window').toBe(
      false
    )
    expect(
      settleMs,
      `Check 7b: unshaped paired open settled in ${settleMs}ms > ${FAST_BASELINE_BUDGET_MS}ms budget`
    ).toBeLessThanOrEqual(FAST_BASELINE_BUDGET_MS)
  })
})
