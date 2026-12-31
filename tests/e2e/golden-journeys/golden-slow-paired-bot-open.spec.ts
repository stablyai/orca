// Permanent slow paired Home Chat Electron E2E journey (zero production source patches or shipping hooks).
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type Page } from '@stablyai/playwright-test'
import {
  launchPairedElectronClient,
  type PairedElectronClient
} from '../remote/paired-runtime/client-hosts/paired-electron-client'
import {
  startSlowChatHost,
  type SlowChatHost,
  type SubscribeGate
} from '../remote/paired-runtime/client-hosts/slow-chat-host'
import {
  analyzeLoadingSign,
  clickSidebarBot,
  computeMaxSampleGapMs,
  enableUnthrottledRendererSampling,
  evaluateSlowChatOpen,
  MAX_SAMPLE_GAP_MS,
  MIN_LOADING_DWELL_MS,
  mulberry32,
  observeRendererWindow,
  startTranscriptObserver,
  stopTranscriptObserver
} from '../remote/paired-runtime/client-hosts/slow-chat-observer'

// Check 7a: #97899 measured 1.4s typical on real slow link (~2.0s headroom) vs +5.3s on main.
const SHAPED_READ_OVERHEAD_BUDGET_MS = 2_000
const FIXED_SEED = 2789

function recordSummary(check: string, payload: Record<string, unknown>): void {
  const outPath = process.env.ORCA_E2E_SLOW_CHAT_SUMMARY_PATH
  if (outPath) {
    mkdirSync(path.dirname(outPath), { recursive: true })
    appendFileSync(outPath, `${JSON.stringify({ check, ...payload })}\n`)
  }
}

async function reloadReady(client: PairedElectronClient): Promise<void> {
  await client.page.reload()
  await client.page.waitForFunction(
    () => window.__store?.getState().workspaceSessionReady === true,
    null,
    { timeout: 30_000 }
  )
  await enableUnthrottledRendererSampling(client.app)
}

const latestFrame = (page: Page) => page.evaluate(() => window.__slowChatObserverLatest?.() ?? null)

async function waitForLoadingSign(page: Page, timeout = 5_000): Promise<boolean> {
  return expect
    .poll(async () => ((await latestFrame(page))?.loadingLabels.length ?? 0) > 0, {
      timeout,
      intervals: [60, 100]
    })
    .toBe(true)
    .then(() => true)
    .catch(() => false)
}

const GATED_SHORT_POLICY = {
  gated: true,
  gateTailHistory: false,
  includeWorkerDockOnCurrent: false,
  useRealHostSizing: false
} as const

async function openAtlasGated(
  host: SlowChatHost,
  page: Page,
  observe = true
): Promise<SubscribeGate> {
  host.setPolicy(GATED_SHORT_POLICY)
  const prior = host.events.filter((e) => e.event === 'subscribe.open').length
  const sub = host.waitForSubscribe(
    (g) => g.sessionId === host.atlasSessionId && g.id > prior,
    20_000
  )
  await (observe
    ? startTranscriptObserver(page, { clickSidebarBot: 'Atlas' })
    : clickSidebarBot(page, 'Atlas'))
  return sub
}

async function warmAtlasNineUpdateTail(host: SlowChatHost, page: Page): Promise<void> {
  const warmSub = await openAtlasGated(host, page, false)
  await expect
    .poll(
      () =>
        page.evaluate(() =>
          Array.from(document.querySelectorAll<HTMLElement>('[data-native-chat-bot-fold-count]'))
            .map((el) => Number.parseInt(el.textContent ?? '', 10))
            .filter(Number.isFinite)
        ),
      { timeout: 20_000 }
    )
    .toContain(9)
  warmSub.emitCurrent({ withWorkerDock: false })
  await clickSidebarBot(page, 'Notebook')
  await expect
    .poll(() => page.locator('[data-native-chat-bot-fold-count]:visible').count(), {
      timeout: 10_000
    })
    .toBe(0)
  host.releaseAllPending()
}

async function selectVisibleRow(page: Page, holdMs: number): Promise<boolean> {
  const ok = await page.evaluate(() => {
    const els = document.querySelectorAll<HTMLElement>(
      '[data-native-chat-bot-fold-count], [data-native-chat-row-key]'
    )
    for (const el of els) {
      const row =
        el.closest('[data-native-chat-row-key], [data-native-chat-transcript-column]') ?? el
      const s = getComputedStyle(row)
      const r = el.getBoundingClientRect()
      if (
        !row.closest('[inert], [aria-hidden="true"], [data-native-chat-concealed="true"]') &&
        s.visibility !== 'hidden' &&
        Number.parseFloat(s.opacity) >= 0.05 &&
        r.width > 0 &&
        r.height > 0 &&
        (el.textContent?.trim().length ?? 0) > 0
      ) {
        const range = document.createRange()
        range.selectNodeContents(el)
        window.getSelection()?.removeAllRanges()
        window.getSelection()?.addRange(range)
        return true
      }
    }
    return false
  })
  if (ok) {
    await observeRendererWindow(page, holdMs)
    await page.evaluate(() => window.getSelection()?.removeAllRanges())
  }
  return ok
}

async function probeTenRowHistory(
  page: Page,
  envId: string,
  sid: string
): Promise<{ ok: boolean; elapsedMs: number; rows: number }> {
  return page.evaluate(
    async ({ selector, sessionId }) => {
      const started = performance.now()
      const res = await window.api.runtimeEnvironments.call({
        selector,
        method: 'agentSession.history',
        params: { sessionId, direction: 'tail', limit: 10 },
        timeoutMs: 30_000
      })
      const payload = res.ok && res.result && typeof res.result === 'object' ? res.result : null
      const pageObj =
        payload && 'page' in payload && payload.page && typeof payload.page === 'object'
          ? payload.page
          : null
      const items =
        pageObj && 'items' in pageObj && Array.isArray(pageObj.items) ? pageObj.items : []
      return {
        ok: Boolean(res.ok && payload && 'ok' in payload && payload.ok === true),
        elapsedMs: Math.round(performance.now() - started),
        rows: items.length
      }
    },
    { selector: envId, sessionId: sid }
  )
}

test.describe('slow paired Home Chat open', () => {
  let host: SlowChatHost
  let client: PairedElectronClient
  let tempRoot: string

  test.beforeAll(async ({ browserName: _b }, testInfo) => {
    void _b
    // Boots the paired test host, bundles the host entry, and launches hidden Electron once.
    test.setTimeout(180_000)
    tempRoot = process.env.ORCA_E2E_SLOW_CHAT_TEMP_ROOT || os.tmpdir()
    mkdirSync(tempRoot, { recursive: true })
    host = await startSlowChatHost({
      baseDir: tempRoot,
      bytesPerSecond: 350_000,
      oneWayLatencyMs: 110
    })
    client = await launchPairedElectronClient(
      { pairingUrl: host.pairingUrl },
      testInfo,
      'SlowChatLab',
      { extraEnv: { ORCA_BACKGROUND_LAUNCH: '1', TMPDIR: tempRoot } }
    )
    await enableUnthrottledRendererSampling(client.app)
    await client.page.setViewportSize({ width: 1140, height: 970 })
    await expect
      .poll(
        () =>
          client.page.evaluate(() =>
            Array.from(document.querySelectorAll<HTMLElement>('*')).some(
              (el) =>
                el.children.length === 0 &&
                el.textContent?.trim() === 'Atlas' &&
                el.getBoundingClientRect().left < 320 &&
                el.getBoundingClientRect().width > 0
            )
          ),
        { timeout: 30_000 }
      )
      .toBe(true)
    await warmAtlasNineUpdateTail(host, client.page)
  })

  test.afterAll(async () => {
    await client?.dispose().catch(() => undefined)
    await host?.dispose().catch(() => undefined)
  })

  test('Check 1, 2 (selection & spacing), 3 (folds & jumps), 4, 6 across fixed-seed multi-timetable scenarios', async () => {
    // Runs two fixed-seed multi-stage slow-open timetables end to end.
    test.setTimeout(180_000)
    const rng = mulberry32(FIXED_SEED)
    const timetables = [
      {
        name: 'seed-2789-early-current-out-of-order-pages',
        selectHoldMs: 250 + Math.floor(rng() * 150),
        currentDelayMs: 650 + Math.floor(rng() * 200),
        pageDelaysMs: [450, 900, 350] as const
      },
      {
        name: 'seed-2789-late-current-staggered-pages',
        selectHoldMs: 280 + Math.floor(rng() * 150),
        currentDelayMs: 950 + Math.floor(rng() * 250),
        pageDelaysMs: [650, 350, 500] as const
      }
    ]
    const violations: string[] = []
    const scenarios: Record<string, unknown>[] = []

    for (let idx = 0; idx < timetables.length; idx += 1) {
      const sc = timetables[idx]!
      if (idx > 0) {
        await reloadReady(client)
        await warmAtlasNineUpdateTail(host, client.page)
      }
      const priorHist = host.events.filter((e) => e.event === 'history.request').length
      const subGate = await openAtlasGated(host, client.page)
      await waitForLoadingSign(client.page, 5_000)
      if (!((await latestFrame(client.page))?.skeletonVisible ?? false)) {
        await selectVisibleRow(client.page, sc.selectHoldMs)
        await waitForLoadingSign(client.page, 6_000)
      }
      await observeRendererWindow(client.page, Math.min(400, sc.currentDelayMs))
      const preCurrentMs = (await latestFrame(client.page))?.ms ?? 0
      subGate.emitCurrent({ withWorkerDock: false })

      let released = 0
      for (let i = 0; i < 3; i += 1) {
        const seg = i + 1
        const gate = await host
          .waitForHistory(
            (g) =>
              g.sessionId === host.atlasSessionId &&
              g.direction === 'before' &&
              g.segment === seg &&
              g.id > priorHist,
            4_000
          )
          .catch(() => null)
        if (!gate) {
          break
        }
        await observeRendererWindow(client.page, sc.pageDelaysMs[i]!)
        gate.release()
        released += 1
      }
      await observeRendererWindow(client.page, 250)
      const openSettledMs = (await latestFrame(client.page))?.ms ?? 0

      subGate.emitDelta()
      await expect
        .poll(async () => (await latestFrame(client.page))?.needsYouRowVisible ?? false, {
          timeout: 10_000
        })
        .toBe(true)

      const evaluation = evaluateSlowChatOpen(await stopTranscriptObserver(client.page), {
        scenarioName: sc.name,
        preCurrentMs,
        openSettledMs
      })
      scenarios.push({
        scenario: sc.name,
        releasedOlderPages: released,
        preCurrentMs,
        openSettledMs,
        ...evaluation
      })
      violations.push(...evaluation.violations)

      await clickSidebarBot(client.page, 'Notebook')
      await expect
        .poll(() => client.page.locator('[data-native-chat-bot-fold-count]:visible').count(), {
          timeout: 10_000
        })
        .toBe(0)
    }

    recordSummary('checks-1-2sel-3-4-6', { scenarios, violations })
    expect(violations, violations.join('\n')).toEqual([])
  })

  test('Check 2 (non-selection + full-kept-page selection): fast settle, reconnect dip, hide/show pane, Needs you pill', async () => {
    // Exercises four sequential slow-open waiting triggers against the real paired Electron app.
    test.setTimeout(120_000)
    const violations: string[] = []
    const triggerResults: Record<string, unknown> = {}
    const checkMetrics = (
      label: string,
      frames: Parameters<typeof computeMaxSampleGapMs>[0],
      forbidDrop = false
    ) => {
      const maxSampleGapMs = computeMaxSampleGapMs(frames)
      const s = analyzeLoadingSign(frames)
      const push = (cond: boolean, msg: string) =>
        cond && violations.push(`Check 2 (${label}): ${msg}`)
      push(
        maxSampleGapMs === null || maxSampleGapMs > MAX_SAMPLE_GAP_MS,
        `max sample gap ${String(maxSampleGapMs)}ms > ${MAX_SAMPLE_GAP_MS}ms`
      )
      push(s.maxSimultaneousLabels > 1, `${s.maxSimultaneousLabels} simultaneous loading signs`)
      push(
        s.minSpacingPx !== null && s.minSpacingPx < 0,
        `negative latest-loading spacing ${String(s.minSpacingPx)}px`
      )
      push(
        forbidDrop && (s.flashCount > 0 || s.completedDwellMs.length > 0),
        `dropped while waiting (${JSON.stringify(s.episodes)})`
      )
      push(!forbidDrop && s.flashCount > 0, `loading sign flashed ${s.flashCount} time(s)`)
      push(
        !forbidDrop &&
          s.minCompletedDwellMs !== null &&
          s.minCompletedDwellMs < MIN_LOADING_DWELL_MS,
        `dwell ${String(s.minCompletedDwellMs)}ms < ${MIN_LOADING_DWELL_MS}ms`
      )
      return { maxSampleGapMs, ...s }
    }

    const subA = await openAtlasGated(host, client.page)
    expect(await waitForLoadingSign(client.page)).toBe(true)
    subA.emitCurrent({ withWorkerDock: false })
    await observeRendererWindow(client.page, 600)
    triggerResults.fastSettle = checkMetrics(
      'fast settle',
      await stopTranscriptObserver(client.page)
    )
    await clickSidebarBot(client.page, 'Notebook')

    const subB1 = await openAtlasGated(host, client.page)
    expect(await waitForLoadingSign(client.page)).toBe(true)
    const subB2P = host.waitForSubscribe(
      (g) => g.sessionId === host.atlasSessionId && g.id > subB1.id,
      15_000
    )
    subB1.disconnect()
    const subB2 = await subB2P
    await waitForLoadingSign(client.page, 6_000)
    await observeRendererWindow(client.page, 400)
    triggerResults.reconnectDip = checkMetrics(
      'reconnect dip',
      await stopTranscriptObserver(client.page),
      true
    )
    subB2.emitCurrent({ withWorkerDock: false })
    await clickSidebarBot(client.page, 'Notebook')

    const subC1 = await openAtlasGated(host, client.page)
    expect(await waitForLoadingSign(client.page)).toBe(true)
    await stopTranscriptObserver(client.page)
    await clickSidebarBot(client.page, 'Notebook')
    await observeRendererWindow(client.page, 200)
    const subC2P = host.waitForSubscribe(
      (g) => g.sessionId === host.atlasSessionId && g.id > subC1.id,
      15_000
    )
    await startTranscriptObserver(client.page, { clickSidebarBot: 'Atlas' })
    const subC2 = await subC2P
    await waitForLoadingSign(client.page)
    await observeRendererWindow(client.page, 700)
    triggerResults.hideShowPane = checkMetrics(
      'hide/show pane',
      await stopTranscriptObserver(client.page)
    )
    subC2.emitCurrent({ withWorkerDock: false })
    await clickSidebarBot(client.page, 'Notebook')

    await reloadReady(client)
    const histBeforeWarm = host.events.length
    host.setPolicy({ gated: false, includeWorkerDockOnCurrent: false, useRealHostSizing: false })
    await clickSidebarBot(client.page, 'Atlas')
    await expect
      .poll(
        () =>
          host.events
            .slice(histBeforeWarm)
            .some((e) => e.event === 'history.reply' && e.detail?.part === 3),
        { timeout: 15_000 }
      )
      .toBe(true)
    await observeRendererWindow(client.page, 200)
    await clickSidebarBot(client.page, 'Notebook')

    const subD = await openAtlasGated(host, client.page)
    expect(await waitForLoadingSign(client.page)).toBe(true)
    expect(await selectVisibleRow(client.page, 260)).toBe(true)
    await waitForLoadingSign(client.page)
    host.setWaitingNeedsYouPill(true)
    const pillShown = await expect
      .poll(async () => (await latestFrame(client.page))?.needsYouPillShown ?? false, {
        timeout: 6_000
      })
      .toBe(true)
      .then(() => true)
      .catch(() => false)
    await observeRendererWindow(client.page, 350)
    host.setWaitingNeedsYouPill(false)
    await expect
      .poll(
        async () => {
          const f = await latestFrame(client.page)
          return Boolean(f && !f.needsYouPillShown && f.loadingLabels.length > 0)
        },
        { timeout: 6_000, intervals: [50, 100] }
      )
      .toBe(true)
      .catch(() => undefined)
    await observeRendererWindow(client.page, 300)
    triggerResults.needsYouPill = {
      pillShown,
      ...checkMetrics('Needs you pill', await stopTranscriptObserver(client.page))
    }
    if (!pillShown) {
      violations.push(
        'Check 2 (Needs you pill): coverage failed — offscreen Needs you pill never appeared'
      )
    }
    subD.emitCurrent({ withWorkerDock: false })
    await clickSidebarBot(client.page, 'Notebook')

    recordSummary('check-2-non-selection', { triggerResults, violations })
    expect(violations, violations.join('\n')).toEqual([])
  })

  test('Check 5: real 15s pre-auth worker-dock dial timeout retries cleanly to 3 running workers', async () => {
    // Waits out the real 15,000ms dialRemoteRuntimeSubscription startup timer plus 5,000ms retry backoff.
    test.setTimeout(90_000)
    const priorDock = host.events.filter((e) => e.event === 'workerDock.subscribe').length
    const sub = await openAtlasGated(host, client.page)
    const preAuthGatePromise = host.armPreAuthDockGate()
    sub.emitCurrent({ withWorkerDock: true })

    const concurrentProbe = await probeTenRowHistory(
      client.page,
      client.environmentId,
      host.atlasSessionId
    )
    expect(
      concurrentProbe.ok && concurrentProbe.rows > 0,
      'Concurrent 10-row read failed on healthy host'
    ).toBe(true)

    const preAuthObs = await preAuthGatePromise
    expect(preAuthObs.timedOutByClient).toBe(true)
    expect(
      preAuthObs.heldMs,
      `Real 15,000ms dial timer did not run (heldMs=${preAuthObs.heldMs})`
    ).toBeGreaterThanOrEqual(14_500)

    const retryGate = await host.waitForWorkerDock((g) => g.attempt > priorDock, 20_000)
    retryGate.emitRunningWorkers(3)
    await expect
      .poll(
        async () =>
          ((await latestFrame(client.page))?.workerDockText ?? []).some((t) => /3/.test(t)),
        { timeout: 10_000 }
      )
      .toBe(true)

    const frames = await stopTranscriptObserver(client.page)
    const maxSampleGapMs = computeMaxSampleGapMs(frames)
    const errorFrame = frames.find((f) => f.workerErrorVisible)
    recordSummary('check-5-worker-dock', {
      preAuthObs,
      concurrentProbe,
      retryAttempt: retryGate.attempt,
      frames: frames.length,
      maxSampleGapMs,
      workerErrorAtMs: errorFrame?.ms ?? null
    })

    await clickSidebarBot(client.page, 'Notebook')
    expect(
      maxSampleGapMs,
      `Check 5 sampling gap ${String(maxSampleGapMs)}ms > ${MAX_SAMPLE_GAP_MS}ms`
    ).toBeLessThanOrEqual(MAX_SAMPLE_GAP_MS)
    expect(
      errorFrame,
      `Check 5: false "Workers couldn't load" shown at ${errorFrame?.ms}ms`
    ).toBeUndefined()
  })

  test('Check 7a: small 10-row read during 15MB upload over shaped 350KB/s 110ms link', async () => {
    // 15MB upload at 350KB/s takes ~43s across the shaped TCP proxy.
    test.setTimeout(120_000)
    const uploadFile = path.join(tempRoot, 'slow-chat-15mb-upload.bin')
    writeFileSync(uploadFile, Buffer.alloc(15 * 1024 * 1024, 0x5a))
    host.setPolicy({ gated: false, includeWorkerDockOnCurrent: false, useRealHostSizing: false })
    host.proxy.setShaping(true)
    try {
      const idle = await probeTenRowHistory(client.page, client.environmentId, host.atlasSessionId)
      expect(idle.ok && idle.rows > 0).toBe(true)
      const bytesBefore = host.proxy.getStats().upstreamBytes
      const started = await client.page.evaluate(
        async ({ envId, sid, filePath }) => {
          const env = (await window.api.runtimeEnvironments.list()).find(
            (item) => item.id === envId
          )
          if (!env || !env.runtimeId) {
            return false
          }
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
            .then((r) => ({
              uploaded: r.uploaded.length,
              failed: r.failed.length,
              skipped: r.skipped.length
            }))
          return true
        },
        { envId: client.environmentId, sid: host.notebookSessionId, filePath: uploadFile }
      )
      expect(started).toBe(true)

      await expect
        .poll(() => host.proxy.getStats().upstreamBytes - bytesBefore, { timeout: 15_000 })
        .toBeGreaterThan(500_000)
      const loaded = await probeTenRowHistory(
        client.page,
        client.environmentId,
        host.atlasSessionId
      )
      expect(loaded.ok && loaded.rows === idle.rows).toBe(true)
      expect(await client.page.evaluate(async () => await window.__slowChatUploadPromise)).toEqual({
        uploaded: 1,
        failed: 0,
        skipped: 0
      })

      const overheadMs = loaded.elapsedMs - idle.elapsedMs
      recordSummary('check-7a-upload-hol', {
        idleMs: idle.elapsedMs,
        loadedMs: loaded.elapsedMs,
        overheadMs,
        budgetMs: SHAPED_READ_OVERHEAD_BUDGET_MS,
        proxyStats: host.proxy.getStats()
      })
      expect(
        loaded.elapsedMs,
        `Check 7a: 10-row read took ${loaded.elapsedMs}ms during upload vs ${idle.elapsedMs}ms idle (+${overheadMs}ms > +${SHAPED_READ_OVERHEAD_BUDGET_MS}ms)`
      ).toBeLessThanOrEqual(idle.elapsedMs + SHAPED_READ_OVERHEAD_BUDGET_MS)
    } finally {
      host.proxy.setShaping(false)
      rmSync(uploadFile, { force: true })
    }
  })

  test('Check 7b: fast unshaped paired Home Chat (real-host-sizing control) uses bounded RPCs and does not bounce', async () => {
    // Opens the unshaped control chat and observes a 1s post-settle stability window.
    test.setTimeout(60_000)
    host.proxy.setShaping(false)
    host.setPolicy({ gated: false, includeWorkerDockOnCurrent: true, useRealHostSizing: true })
    await clickSidebarBot(client.page, 'Notebook')
    const eventsBefore = host.events.length
    const clickedAt = Date.now()
    await startTranscriptObserver(client.page, { clickSidebarBot: 'Atlas' })
    await expect
      .poll(
        async () => {
          const l = await latestFrame(client.page)
          return Boolean(
            l?.hasTranscript &&
            l.rowKeys.length > 0 &&
            l.loadingLabels.length === 0 &&
            l.workerDockText.some((t) => /3/.test(t)) &&
            !l.workerErrorVisible
          )
        },
        { timeout: 15_000 }
      )
      .toBe(true)

    const settleMs = Date.now() - clickedAt
    await observeRendererWindow(client.page, 1_100)
    const frames = await stopTranscriptObserver(client.page)
    const maxSampleGapMs = computeMaxSampleGapMs(frames)
    const openEvents = host.events.slice(eventsBefore)
    const countEv = (name: string, atlasOnly = true) =>
      openEvents.filter(
        (e) => e.event === name && (!atlasOnly || e.detail?.sessionId === host.atlasSessionId)
      ).length
    const rpcCounts = {
      botChatOpen: countEv('bots.chat.open'),
      subscribeOpen: countEv('subscribe.open'),
      historyRequest: countEv('history.request'),
      workerDockSubscribe: countEv('workerDock.subscribe', false)
    }

    const tailFrames = frames.filter((f) => f.hasTranscript && f.ms >= settleMs)
    const last = tailFrames.at(-1)
    const bounceReasons = new Set<string>()
    for (const f of last ? tailFrames : []) {
      if (f.loadingLabels.length > 0) {
        bounceReasons.add(`loadingLabels:${f.loadingLabels.join('|')}`)
      }
      if (f.workerErrorVisible) {
        bounceReasons.add('workerErrorVisible')
      }
      if (Math.abs(f.scrollTop - last!.scrollTop) > 3) {
        bounceReasons.add(`scrollTop:${f.scrollTop}->${last!.scrollTop}`)
      }
      if (f.foldCounts.join(',') !== last!.foldCounts.join(',')) {
        bounceReasons.add(`foldCounts:${f.foldCounts.join(',')}->${last!.foldCounts.join(',')}`)
      }
    }
    recordSummary('check-7b-fast-baseline', {
      settleMs,
      maxSampleGapMs,
      rpcCounts,
      tailFrames: tailFrames.length,
      bounced: bounceReasons.size > 0,
      bounceReasons: [...bounceReasons]
    })

    expect(
      maxSampleGapMs,
      `Check 7b sampling gap ${String(maxSampleGapMs)}ms > ${MAX_SAMPLE_GAP_MS}ms`
    ).toBeLessThanOrEqual(MAX_SAMPLE_GAP_MS)
    expect(rpcCounts.subscribeOpen).toBeLessThanOrEqual(1)
    expect(rpcCounts.historyRequest).toBeLessThanOrEqual(4)
    expect(rpcCounts.workerDockSubscribe).toBeLessThanOrEqual(1)
    expect(
      bounceReasons.size,
      `Check 7b bounced during 1s stability window (${[...bounceReasons].join('; ')})`
    ).toBe(0)
  })
})
