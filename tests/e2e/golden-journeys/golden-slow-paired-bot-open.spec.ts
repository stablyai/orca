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
  clickSidebarBot,
  computeMaxSampleGapMs,
  enableUnthrottledRendererSampling,
  evaluateLoadingTrigger,
  evaluateSlowChatOpen,
  mulberry32,
  observeRendererWindow,
  runWithSamplingRetry,
  startTranscriptObserver,
  stopTranscriptObserver
} from '../remote/paired-runtime/client-hosts/slow-chat-observer'

// Check 7a: steady-state (>4s) enforces idle+2,000ms; first 4s allows idle+3,500ms only for the
// known initial 4x256 KiB fast-link trade-off (still logged distinctly so it is never hidden).
const CHECK_7A_REST_BUDGET_MS = 2_000
const CHECK_7A_START_BUDGET_MS = 3_500
const CHECK_7A_START_WINDOW_MS = 4_000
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
const pollTrue = (fn: () => Promise<boolean> | boolean, timeout = 10_000, intervals = [60, 100]) =>
  expect
    .poll(fn, { timeout, intervals })
    .toBe(true)
    .then(
      () => true,
      () => false
    )
const waitForLoadingSign = (page: Page, timeout = 5_000) =>
  pollTrue(async () => ((await latestFrame(page))?.loadingLabels.length ?? 0) > 0, timeout)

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

async function switchToNotebookSettled(page: Page): Promise<void> {
  await clickSidebarBot(page, 'Notebook')
  expect(
    await pollTrue(
      async () => (await page.locator('[data-native-chat-bot-fold-count]:visible').count()) === 0
    )
  ).toBe(true)
}

async function warmAtlasNineUpdateTail(host: SlowChatHost, page: Page): Promise<void> {
  const warmSub = await openAtlasGated(host, page, false)
  expect(
    await pollTrue(
      () =>
        page.evaluate(() =>
          Array.from(
            document.querySelectorAll<HTMLElement>('[data-native-chat-bot-fold-count]')
          ).some((el) => Number.parseInt(el.textContent ?? '', 10) === 9)
        ),
      20_000
    )
  ).toBe(true)
  warmSub.emitCurrent({ withWorkerDock: false })
  await switchToNotebookSettled(page)
  host.releaseAllPending()
}

const hasFullOffscreenTranscript = (page: Page, requireSettled: boolean): Promise<boolean> =>
  page.evaluate((settled) => {
    const foldOk = Array.from(
      document.querySelectorAll<HTMLElement>('[data-native-chat-bot-fold-count]')
    ).some((el) => Number.parseInt(el.textContent ?? '', 10) >= 61)
    const scroller = Array.from(
      document.querySelectorAll<HTMLElement>('[data-native-chat-scroll]')
    ).find((el) => el.getBoundingClientRect().height > 0)
    const offscreenOk = Boolean(scroller && scroller.scrollHeight > scroller.clientHeight + 200)
    if (!settled || !foldOk || !offscreenOk) {
      return !settled && foldOk && offscreenOk
    }
    return !Array.from(
      document.querySelectorAll<HTMLElement>(
        '[data-native-chat-latest-loading], [data-native-chat-older-history]'
      )
    ).some(
      (el) => el.getBoundingClientRect().height > 0 && (el.textContent?.trim().length ?? 0) > 0
    )
  }, requireSettled)

async function selectVisibleRow(page: Page, holdMs: number): Promise<boolean> {
  const ok = await page.evaluate(() => {
    for (const el of document.querySelectorAll<HTMLElement>(
      '[data-native-chat-bot-fold-count], [data-native-chat-row-key]'
    )) {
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

const probeTenRowHistory = (page: Page, selector: string, sessionId: string) =>
  page.evaluate(
    async (args) => {
      const started = performance.now()
      const res = await window.api.runtimeEnvironments.call({
        selector: args.selector,
        method: 'agentSession.history',
        params: { sessionId: args.sessionId, direction: 'tail', limit: 10 },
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
    { selector, sessionId }
  )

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
    expect(
      await pollTrue(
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
        30_000
      )
    ).toBe(true)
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
      const measured = await runWithSamplingRetry(`[${sc.name}] `, async (attempt) => {
        if (idx > 0 || attempt > 1) {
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
          const gate = await host
            .waitForHistory(
              (g) =>
                g.sessionId === host.atlasSessionId &&
                g.direction === 'before' &&
                g.segment === i + 1 &&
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
        expect(
          await pollTrue(async () => (await latestFrame(client.page))?.needsYouRowVisible ?? false)
        ).toBe(true)
        const evaluation = evaluateSlowChatOpen(await stopTranscriptObserver(client.page), {
          scenarioName: sc.name,
          preCurrentMs,
          openSettledMs
        })
        await switchToNotebookSettled(client.page)
        return { releasedOlderPages: released, preCurrentMs, openSettledMs, ...evaluation }
      })
      scenarios.push({ scenario: sc.name, ...measured.result, ...measured })
      violations.push(...measured.violations)
    }

    recordSummary('checks-1-2sel-3-4-6', { scenarios, violations })
    expect(violations, violations.join('\n')).toEqual([])
  })

  test('Check 2 (non-selection + full-kept-page selection): fast settle, reconnect dip, hide/show pane, Needs you pill', async () => {
    // Exercises four sequential slow-open waiting triggers against the real paired Electron app.
    test.setTimeout(120_000)
    const violations: string[] = []
    const triggerResults: Record<string, unknown> = {}
    const runTrigger = async <
      T extends { maxSampleGapMs: number | null; productViolations: string[] }
    >(
      key: string,
      label: string,
      fn: (attempt: number) => Promise<T>
    ) => {
      const m = await runWithSamplingRetry(`Check 2 (${label}): `, fn)
      triggerResults[key] = { ...m.result, ...m }
      violations.push(...m.violations)
    }

    const nextAtlasSub = (afterId: number) =>
      host.waitForSubscribe((g) => g.sessionId === host.atlasSessionId && g.id > afterId, 15_000)

    await runTrigger('fastSettle', 'fast settle', async () => {
      const subA = await openAtlasGated(host, client.page)
      expect(await waitForLoadingSign(client.page)).toBe(true)
      subA.emitCurrent({ withWorkerDock: false })
      await observeRendererWindow(client.page, 600)
      const res = evaluateLoadingTrigger('fast settle', await stopTranscriptObserver(client.page))
      await switchToNotebookSettled(client.page)
      return res
    })

    await runTrigger('reconnectDip', 'reconnect dip', async () => {
      const subB1 = await openAtlasGated(host, client.page)
      expect(await waitForLoadingSign(client.page)).toBe(true)
      const subB2P = nextAtlasSub(subB1.id)
      subB1.disconnect()
      const subB2 = await subB2P
      await waitForLoadingSign(client.page, 6_000)
      await observeRendererWindow(client.page, 400)
      const res = evaluateLoadingTrigger(
        'reconnect dip',
        await stopTranscriptObserver(client.page),
        true
      )
      subB2.emitCurrent({ withWorkerDock: false })
      await switchToNotebookSettled(client.page)
      return res
    })

    await runTrigger('hideShowPane', 'hide/show pane', async () => {
      const subC1 = await openAtlasGated(host, client.page)
      expect(await waitForLoadingSign(client.page)).toBe(true)
      await stopTranscriptObserver(client.page)
      await switchToNotebookSettled(client.page)
      await observeRendererWindow(client.page, 150)
      const subC2P = nextAtlasSub(subC1.id)
      await startTranscriptObserver(client.page, { clickSidebarBot: 'Atlas' })
      const subC2 = await subC2P
      await waitForLoadingSign(client.page)
      await observeRendererWindow(client.page, 700)
      const res = evaluateLoadingTrigger(
        'hide/show pane',
        await stopTranscriptObserver(client.page)
      )
      subC2.emitCurrent({ withWorkerDock: false })
      await switchToNotebookSettled(client.page)
      return res
    })

    const warmFullTranscript = async (): Promise<void> => {
      host.setWaitingNeedsYouPill(false)
      await reloadReady(client)
      host.setPolicy({ gated: false, includeWorkerDockOnCurrent: false, useRealHostSizing: false })
      await clickSidebarBot(client.page, 'Atlas')
      // Wait for real renderer preconditions: full 61-update history committed, offscreen height, settled.
      expect(
        await pollTrue(() => hasFullOffscreenTranscript(client.page, true), 20_000, [100, 200])
      ).toBe(true)
      await switchToNotebookSettled(client.page)
    }
    await warmFullTranscript()

    await runTrigger('needsYouPill', 'Needs you pill', async (attempt) => {
      if (attempt > 1) {
        await warmFullTranscript()
      }
      const subD = await openAtlasGated(host, client.page)
      expect(await waitForLoadingSign(client.page)).toBe(true)
      expect(await pollTrue(() => hasFullOffscreenTranscript(client.page, false), 10_000)).toBe(
        true
      )
      expect(await selectVisibleRow(client.page, 260)).toBe(true)
      await waitForLoadingSign(client.page)
      host.setWaitingNeedsYouPill(true)
      const pillShown = await pollTrue(
        async () => (await latestFrame(client.page))?.needsYouPillShown ?? false,
        10_000,
        [50, 100, 200]
      )
      await observeRendererWindow(client.page, 350)
      host.setWaitingNeedsYouPill(false)
      await pollTrue(async () => {
        const f = await latestFrame(client.page)
        return Boolean(f && !f.needsYouPillShown && f.loadingLabels.length > 0)
      }, 10_000)
      await observeRendererWindow(client.page, 300)
      const res = evaluateLoadingTrigger(
        'Needs you pill',
        await stopTranscriptObserver(client.page)
      )
      if (!pillShown) {
        res.productViolations.push(
          'Check 2 (Needs you pill): coverage failed — offscreen Needs you pill never appeared'
        )
      }
      subD.emitCurrent({ withWorkerDock: false })
      await switchToNotebookSettled(client.page)
      return { pillShown, ...res }
    })

    recordSummary('check-2-non-selection', { triggerResults, violations })
    expect(violations, violations.join('\n')).toEqual([])
  })

  test('Check 5: real 15s pre-auth worker-dock dial timeout retries cleanly to 3 running workers', async () => {
    // Waits out the real 15,000ms dialRemoteRuntimeSubscription startup timer plus 5,000ms retry backoff.
    test.setTimeout(150_000)
    const measured = await runWithSamplingRetry('Check 5: ', async () => {
      const priorDock = host.events.filter((e) => e.event === 'workerDock.subscribe').length
      const sub = await openAtlasGated(host, client.page)
      const preAuthGatePromise = host.armPreAuthDockGate()
      sub.emitCurrent({ withWorkerDock: true })
      const probe = await probeTenRowHistory(client.page, client.environmentId, host.atlasSessionId)
      expect(probe.ok && probe.rows > 0, 'Concurrent 10-row read failed').toBe(true)
      const preAuthObs = await preAuthGatePromise
      expect(preAuthObs.timedOutByClient).toBe(true)
      expect(
        preAuthObs.heldMs,
        `Real 15s timer did not run (${preAuthObs.heldMs}ms)`
      ).toBeGreaterThanOrEqual(14_500)
      const retryGate = await host.waitForWorkerDock((g) => g.attempt > priorDock, 20_000)
      retryGate.emitRunningWorkers(3)
      expect(
        await pollTrue(async () =>
          ((await latestFrame(client.page))?.workerDockText ?? []).some((t) => /3/.test(t))
        )
      ).toBe(true)
      const frames = await stopTranscriptObserver(client.page)
      const errorFrame = frames.find((f) => f.workerErrorVisible)
      await switchToNotebookSettled(client.page)
      return {
        preAuthObs,
        concurrentProbe: probe,
        retryAttempt: retryGate.attempt,
        frames: frames.length,
        maxSampleGapMs: computeMaxSampleGapMs(frames),
        workerErrorAtMs: errorFrame?.ms ?? null,
        productViolations: errorFrame
          ? [`Check 5: false "Workers couldn't load" shown at ${errorFrame.ms}ms`]
          : []
      }
    })
    recordSummary('check-5-worker-dock', { ...measured.result, ...measured })
    expect(measured.violations, measured.violations.join('\n')).toEqual([])
  })

  test('Check 7a: small 10-row reads across 15MB upload over shaped 350KB/s 110ms link', async () => {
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
          const env = (await window.api.runtimeEnvironments.list()).find((i) => i.id === envId)
          if (!env?.runtimeId) {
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
      const reads: {
        phase: 'start' | 'rest'
        dataElapsedMs: number
        uploadedBytes: number
        elapsedMs: number
        overheadMs: number
      }[] = []
      let uploadSettled = false
      const uploadDone = client.page
        .evaluate(async () => await window.__slowChatUploadPromise)
        .then((res) => ((uploadSettled = true), res))
      expect(
        await pollTrue(
          () => uploadSettled || host.proxy.getStats().upstreamBytes - bytesBefore >= 500_000,
          15_000
        )
      ).toBe(true)
      const firstDataAt = Date.now()
      while (!uploadSettled) {
        const uploadedBytes = host.proxy.getStats().upstreamBytes - bytesBefore
        if (uploadedBytes >= 14_500_000) {
          break
        }
        const dataElapsedMs = Date.now() - firstDataAt
        const probe = await probeTenRowHistory(
          client.page,
          client.environmentId,
          host.atlasSessionId
        )
        expect(probe.ok && probe.rows === idle.rows).toBe(true)
        reads.push({
          phase: dataElapsedMs <= CHECK_7A_START_WINDOW_MS ? 'start' : 'rest',
          dataElapsedMs,
          uploadedBytes,
          elapsedMs: probe.elapsedMs,
          overheadMs: probe.elapsedMs - idle.elapsedMs
        })
        if (!uploadSettled) {
          await observeRendererWindow(client.page, Math.max(150, 1_000 - probe.elapsedMs))
        }
      }
      expect(await uploadDone).toEqual({ uploaded: 1, failed: 0, skipped: 0 })
      const win = (phase: 'start' | 'rest') => {
        const s = reads
          .filter((r) => r.phase === phase)
          .map((r) => r.overheadMs)
          .sort((a, b) => a - b)
        return {
          count: s.length,
          medianOverheadMs: s[Math.floor(s.length / 2)] ?? null,
          worstOverheadMs: s.at(-1) ?? null
        }
      }
      const startWindow = win('start')
      const restWindow = win('rest')
      recordSummary('check-7a-upload-hol', {
        idleMs: idle.elapsedMs,
        startWindow,
        restWindow,
        budgets: { startMs: CHECK_7A_START_BUDGET_MS, restMs: CHECK_7A_REST_BUDGET_MS },
        reads,
        proxyStats: host.proxy.getStats()
      })
      expect(startWindow.count, 'Check 7a captured no reads in first 4s').toBeGreaterThanOrEqual(1)
      expect(restWindow.count, 'Check 7a captured too few reads after 4s').toBeGreaterThanOrEqual(3)
      const violations = [
        startWindow.worstOverheadMs! > CHECK_7A_START_BUDGET_MS
          ? `Check 7a (first 4s): worst +${startWindow.worstOverheadMs}ms (median +${startWindow.medianOverheadMs}ms) > +${CHECK_7A_START_BUDGET_MS}ms (idle=${idle.elapsedMs}ms)`
          : '',
        restWindow.worstOverheadMs! > CHECK_7A_REST_BUDGET_MS
          ? `Check 7a (>4s rest): worst +${restWindow.worstOverheadMs}ms (median +${restWindow.medianOverheadMs}ms) > +${CHECK_7A_REST_BUDGET_MS}ms (idle=${idle.elapsedMs}ms)`
          : ''
      ].filter(Boolean)
      expect(violations, violations.join('\n')).toEqual([])
    } finally {
      host.proxy.setShaping(false)
      rmSync(uploadFile, { force: true })
    }
  })

  test('Check 7b: fast unshaped paired Home Chat (real-host-sizing control) uses bounded RPCs and does not bounce', async () => {
    // Opens the unshaped control chat and observes a 1s post-settle stability window.
    test.setTimeout(90_000)
    const measured = await runWithSamplingRetry('Check 7b: ', async () => {
      host.proxy.setShaping(false)
      host.setPolicy({ gated: false, includeWorkerDockOnCurrent: true, useRealHostSizing: true })
      await switchToNotebookSettled(client.page)
      const eventsBefore = host.events.length
      const clickedAt = Date.now()
      await startTranscriptObserver(client.page, { clickSidebarBot: 'Atlas' })
      expect(
        await pollTrue(async () => {
          const l = await latestFrame(client.page)
          return Boolean(
            l?.hasTranscript &&
            l.rowKeys.length > 0 &&
            l.loadingLabels.length === 0 &&
            l.workerDockText.some((t) => /3/.test(t)) &&
            !l.workerErrorVisible
          )
        }, 15_000)
      ).toBe(true)
      const settleMs = Date.now() - clickedAt
      await observeRendererWindow(client.page, 1_100)
      const frames = await stopTranscriptObserver(client.page)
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
        const add = (cond: boolean, msg: string) => cond && bounceReasons.add(msg)
        add(f.loadingLabels.length > 0, `loadingLabels:${f.loadingLabels.join('|')}`)
        add(f.workerErrorVisible, 'workerErrorVisible')
        add(
          Math.abs(f.scrollTop - last!.scrollTop) > 3,
          `scrollTop:${f.scrollTop}->${last!.scrollTop}`
        )
        add(
          f.foldCounts.join(',') !== last!.foldCounts.join(','),
          `foldCounts:${f.foldCounts.join(',')}->${last!.foldCounts.join(',')}`
        )
      }
      const productViolations = [
        rpcCounts.subscribeOpen > 1 ? `Check 7b: subscribeOpen ${rpcCounts.subscribeOpen} > 1` : '',
        rpcCounts.historyRequest > 2
          ? `Check 7b: historyRequest ${rpcCounts.historyRequest} > 2`
          : '',
        rpcCounts.workerDockSubscribe > 1
          ? `Check 7b: workerDockSubscribe ${rpcCounts.workerDockSubscribe} > 1`
          : '',
        bounceReasons.size > 0 ? `Check 7b bounced (${[...bounceReasons].join('; ')})` : ''
      ].filter(Boolean)
      return {
        settleMs,
        maxSampleGapMs: computeMaxSampleGapMs(frames),
        rpcCounts,
        tailFrames: tailFrames.length,
        bounced: bounceReasons.size > 0,
        bounceReasons: [...bounceReasons],
        productViolations
      }
    })
    recordSummary('check-7b-fast-baseline', { ...measured.result, ...measured })
    expect(measured.violations, measured.violations.join('\n')).toEqual([])
  })
})
