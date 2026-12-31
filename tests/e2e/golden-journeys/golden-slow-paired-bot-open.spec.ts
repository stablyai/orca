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
  stopTranscriptObserver,
  waitObserverFrame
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

const atlasInSidebar = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('*')].some(
      (el) =>
        el.children.length === 0 &&
        el.textContent?.trim() === 'Atlas' &&
        el.getBoundingClientRect().left < 320 &&
        el.getBoundingClientRect().width > 0
    )
  )

async function reloadReady(client: PairedElectronClient): Promise<void> {
  await client.page.reload()
  await client.page.waitForFunction(
    () => window.__store?.getState().workspaceSessionReady === true,
    null,
    { timeout: 30_000 }
  )
  await enableUnthrottledRendererSampling(client.app)
  await mustPoll(() => atlasInSidebar(client.page), 30_000)
  await observeRendererWindow(client.page, 300)
}

const latestFrame = (page: Page) => page.evaluate(() => window.__slowChatObserverLatest?.() ?? null)
const mustPoll = (fn: () => Promise<boolean> | boolean, timeout = 10_000, intervals = [60, 100]) =>
  expect.poll(fn, { timeout, intervals }).toBe(true)
const waitForLoadingSign = (page: Page, timeout = 5_000) =>
  waitObserverFrame(page, 'loading', timeout)

async function finishSlowOpen(
  host: SlowChatHost,
  page: Page,
  subGate: SubscribeGate,
  opts: {
    priorHist: number
    scenarioName: string
    delaysMs: readonly number[]
    matchSegment: boolean
  }
) {
  const preCurrentMs = (await latestFrame(page))?.ms ?? 0
  subGate.emitCurrent({ withWorkerDock: false })
  const seen = new Set<number>()
  let releasedOlderPages = 0
  for (let i = 0; i < opts.delaysMs.length; i += 1) {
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
    await observeRendererWindow(page, opts.delaysMs[i]!)
    gate.release()
    releasedOlderPages += 1
  }
  await observeRendererWindow(page, 250)
  const openSettledMs = (await latestFrame(page))?.ms ?? 0
  subGate.emitDelta()
  expect(await waitObserverFrame(page, 'needsYouRow', 10_000)).toBe(true)
  const evaluation = evaluateSlowChatOpen(await stopTranscriptObserver(page), {
    scenarioName: opts.scenarioName,
    preCurrentMs,
    openSettledMs
  })
  await switchToNotebookSettled(page)
  return { releasedOlderPages, preCurrentMs, openSettledMs, ...evaluation }
}

const openAtlasGated = async (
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
    ? startTranscriptObserver(page, { clickSidebarBot: 'Atlas' })
    : clickSidebarBot(page, 'Atlas'))
  return sub
}

const switchToNotebookSettled = async (page: Page): Promise<void> => {
  await clickSidebarBot(page, 'Notebook')
  await mustPoll(
    async () => (await page.locator('[data-native-chat-bot-fold-count]:visible').count()) === 0
  )
}

async function warmAtlasNineUpdateTail(host: SlowChatHost, page: Page): Promise<void> {
  const warmSub = await openAtlasGated(host, page, false)
  await mustPoll(
    () =>
      page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('[data-native-chat-bot-fold-count]')].some(
          (el) => Number.parseInt(el.textContent ?? '', 10) === 9
        )
      ),
    20_000
  )
  warmSub.emitCurrent({ withWorkerDock: false })
  await switchToNotebookSettled(page)
  host.releaseAllPending()
}

const hasFullOffscreenTranscript = (page: Page): Promise<boolean> =>
  page.evaluate(() => {
    const foldTotal = [
      ...document.querySelectorAll<HTMLElement>('[data-native-chat-bot-fold-count]')
    ].reduce((sum, el) => sum + (Number.parseInt(el.textContent ?? '', 10) || 0), 0)
    const scroller = [...document.querySelectorAll<HTMLElement>('[data-native-chat-scroll]')].find(
      (el) => el.getBoundingClientRect().height > 0
    )
    return Boolean(
      foldTotal >= 61 && scroller && scroller.scrollHeight > scroller.clientHeight + 200
    )
  })

const selectVisibleRow = async (page: Page, holdMs: number): Promise<boolean> => {
  const ok = await page.evaluate(() => {
    const hit = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-native-chat-bot-fold-count], [data-native-chat-row-key]'
      )
    ].find((el) => {
      const row =
        el.closest('[data-native-chat-row-key], [data-native-chat-transcript-column]') ?? el
      const s = getComputedStyle(row)
      const r = el.getBoundingClientRect()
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
    await observeRendererWindow(page, holdMs)
    await page.evaluate(() => window.getSelection()?.removeAllRanges())
  }
  return ok
}

const probeTenRowHistory = (page: Page, selector: string, sessionId: string) =>
  page.evaluate(
    async ([s, sid]) => {
      const started = performance.now()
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
        elapsedMs: Math.round(performance.now() - started),
        rows: pg && 'items' in pg && Array.isArray(pg.items) ? pg.items.length : 0
      }
    },
    [selector, sessionId] as const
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
      {
        extraEnv: { ORCA_BACKGROUND_LAUNCH: '1', TMPDIR: tempRoot }
      }
    )
    await enableUnthrottledRendererSampling(client.app)
    await client.page.setViewportSize({ width: 1140, height: 970 })
    await mustPoll(() => atlasInSidebar(client.page), 30_000)
    await warmAtlasNineUpdateTail(host, client.page)
  })

  test.afterAll(async () => {
    await client?.dispose().catch(() => undefined)
    await host?.dispose().catch(() => undefined)
  })

  test('Check 1, 2 (selection & spacing), 3 (folds & jumps), 4, 6 across fixed-seed multi-timetable scenarios', async () => {
    // Runs two fixed-seed segmented slow-open timetables end to end.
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
    for (const [idx, sc] of timetables.entries()) {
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
        return finishSlowOpen(host, client.page, subGate, {
          priorHist,
          scenarioName: sc.name,
          delaysMs: sc.pageDelaysMs,
          matchSegment: true
        })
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
    const runTrigger = async (
      key: string,
      label: string,
      fn: (
        attempt: number
      ) => Promise<{ maxSampleGapMs: number | null; productViolations: string[] }>
    ) => {
      const m = await runWithSamplingRetry(`Check 2 (${label}): `, fn)
      triggerResults[key] = { ...m.result, ...m }
      violations.push(...m.violations)
    }
    const nextAtlasSub = (afterId: number) =>
      host.waitForSubscribe((g) => g.sessionId === host.atlasSessionId && g.id > afterId, 15_000)
    const finish = async (label: string, sub?: SubscribeGate, forbidDrop = false) => {
      const res = evaluateLoadingTrigger(
        label,
        await stopTranscriptObserver(client.page),
        forbidDrop
      )
      sub?.emitCurrent({ withWorkerDock: false })
      await switchToNotebookSettled(client.page)
      return res
    }
    const openWaiting = async (gateTail = false) => {
      const sub = await openAtlasGated(host, client.page, true, gateTail)
      expect(await waitForLoadingSign(client.page)).toBe(true)
      return sub
    }

    await runTrigger('fastSettle', 'fast settle', async () => {
      ;(await openWaiting()).emitCurrent({ withWorkerDock: false })
      await observeRendererWindow(client.page, 600)
      return finish('fast settle')
    })

    await runTrigger('reconnectDip', 'reconnect dip', async () => {
      const subB1 = await openWaiting()
      const subB2P = nextAtlasSub(subB1.id)
      subB1.disconnect()
      const subB2 = await subB2P
      await waitForLoadingSign(client.page, 6_000)
      await observeRendererWindow(client.page, 400)
      return finish('reconnect dip', subB2, true)
    })

    await runTrigger('hideShowPane', 'hide/show pane', async () => {
      const subC1 = await openWaiting()
      await stopTranscriptObserver(client.page)
      await switchToNotebookSettled(client.page)
      await observeRendererWindow(client.page, 150)
      const subC2P = nextAtlasSub(subC1.id)
      await startTranscriptObserver(client.page, { clickSidebarBot: 'Atlas' })
      const subC2 = await subC2P
      await waitForLoadingSign(client.page)
      await observeRendererWindow(client.page, 700)
      return finish('hide/show pane', subC2)
    })

    const pillLoc = client.page.locator('[data-native-chat-needs-you-island][data-shown="true"]')
    const warmFullTranscript = async () => {
      host.setWaitingNeedsYouPill(false)
      await reloadReady(client)
      host.setPolicy({ gated: false, includeWorkerDockOnCurrent: false, useRealHostSizing: false })
      await clickSidebarBot(client.page, 'Atlas')
      await mustPoll(() => hasFullOffscreenTranscript(client.page), 20_000, [100, 200])
      host.setWaitingNeedsYouPill(true)
      await mustPoll(() => pillLoc.isVisible(), 15_000, [100, 200])
      host.setWaitingNeedsYouPill(false)
      await mustPoll(async () => !(await pillLoc.isVisible()), 15_000, [100, 200])
      await switchToNotebookSettled(client.page)
    }
    await warmFullTranscript()

    await runTrigger('needsYouPill', 'Needs you pill', async (attempt) => {
      if (attempt > 1) {
        await warmFullTranscript()
      }
      // Gate tail history so the kept full transcript stays mounted while waiting.
      const subD = await openWaiting(true)
      await mustPoll(() => hasFullOffscreenTranscript(client.page), 10_000)
      expect(await selectVisibleRow(client.page, 260)).toBe(true)
      await waitForLoadingSign(client.page)
      host.setWaitingNeedsYouPill(true)
      const pillShown = await waitObserverFrame(client.page, 'needsYouPill', 10_000)
      await observeRendererWindow(client.page, 350)
      host.setWaitingNeedsYouPill(false)
      await waitObserverFrame(client.page, 'needsYouPillCleared', 10_000)
      await observeRendererWindow(client.page, 300)
      const res = await finish('Needs you pill', subD)
      host.releaseAllPending()
      if (!pillShown) {
        res.productViolations.push(
          'Check 2 (Needs you pill): coverage failed — offscreen Needs you pill never appeared'
        )
      }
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
      expect(await waitObserverFrame(client.page, 'worker3', 10_000)).toBe(true)
      const frames = await stopTranscriptObserver(client.page)
      const errorFrame = frames.find((f) => f.workerErrorVisible)
      await switchToNotebookSettled(client.page)
      return {
        preAuthObs,
        concurrentProbe: probe,
        retryAttempt: retryGate.attempt,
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
      const startRead = await client.page.evaluate(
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
      expect(startRead).toBe(true)
      const reads: { phase: 'start' | 'rest'; overheadMs: number }[] = []
      let uploadSettled = false
      const uploadDone = client.page
        .evaluate(() => window.__slowChatUploadPromise)
        .then((res) => ((uploadSettled = true), res))
      await mustPoll(
        () => uploadSettled || host.proxy.getStats().upstreamBytes - bytesBefore >= 500_000,
        15_000
      )
      const firstDataAt = Date.now()
      while (!uploadSettled && host.proxy.getStats().upstreamBytes - bytesBefore < 14_500_000) {
        const probe = await probeTenRowHistory(
          client.page,
          client.environmentId,
          host.atlasSessionId
        )
        expect(probe.ok && probe.rows === idle.rows).toBe(true)
        reads.push({
          phase: Date.now() - firstDataAt <= CHECK_7A_START_WINDOW_MS ? 'start' : 'rest',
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
      const [startWindow, restWindow] = [win('start'), win('rest')]
      recordSummary('check-7a-upload-hol', {
        idleMs: idle.elapsedMs,
        startWindow,
        restWindow,
        proxyStats: host.proxy.getStats()
      })
      expect(startWindow.count, 'Check 7a captured no reads in first 4s').toBeGreaterThanOrEqual(1)
      expect(restWindow.count, 'Check 7a captured too few reads after 4s').toBeGreaterThanOrEqual(3)
      const violations = (
        [
          ['first 4s', startWindow, CHECK_7A_START_BUDGET_MS],
          ['>4s rest', restWindow, CHECK_7A_REST_BUDGET_MS]
        ] as const
      )
        .filter(([, w, budget]) => w.worstOverheadMs! > budget)
        .map(
          ([label, w, budget]) =>
            `Check 7a (${label}): worst +${w.worstOverheadMs}ms (median +${w.medianOverheadMs}ms) > +${budget}ms (idle=${idle.elapsedMs}ms)`
        )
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
      await mustPoll(async () => {
        const l = await latestFrame(client.page)
        return Boolean(
          l?.hasTranscript &&
          l.rowKeys.length > 0 &&
          l.loadingLabels.length === 0 &&
          l.workerDockText.some((t) => /3/.test(t)) &&
          !l.workerErrorVisible
        )
      }, 15_000)
      const settleMs = Date.now() - clickedAt
      await observeRendererWindow(client.page, 1_100)
      const frames = await stopTranscriptObserver(client.page)
      const countEv = (name: string, atlasOnly = true) =>
        host.events
          .slice(eventsBefore)
          .filter(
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
      const foldStr = (f: (typeof tailFrames)[number]) => f.folds.map((x) => x.count).join(',')
      const bounceReasons = new Set<string>()
      for (const f of last ? tailFrames : []) {
        const add = (c: boolean, m: string) => c && bounceReasons.add(m)
        add(f.loadingLabels.length > 0, `loadingLabels:${f.loadingLabels.join('|')}`)
        add(f.workerErrorVisible, 'workerErrorVisible')
        add(
          Math.abs(f.scrollTop - last!.scrollTop) > 3,
          `scrollTop:${f.scrollTop}->${last!.scrollTop}`
        )
        add(foldStr(f) !== foldStr(last!), `foldCounts:${foldStr(f)}->${foldStr(last!)}`)
      }
      const productViolations = [
        rpcCounts.subscribeOpen > 1 && `Check 7b: subscribeOpen ${rpcCounts.subscribeOpen} > 1`,
        rpcCounts.historyRequest > 2 && `Check 7b: historyRequest ${rpcCounts.historyRequest} > 2`,
        rpcCounts.workerDockSubscribe > 1 &&
          `Check 7b: workerDockSubscribe ${rpcCounts.workerDockSubscribe} > 1`,
        bounceReasons.size > 0 && `Check 7b bounced (${[...bounceReasons].join('; ')})`
      ].filter((v): v is string => typeof v === 'string')
      return {
        settleMs,
        maxSampleGapMs: computeMaxSampleGapMs(frames),
        rpcCounts,
        bounceReasons: [...bounceReasons],
        productViolations
      }
    })
    recordSummary('check-7b-fast-baseline', { ...measured.result, ...measured })
    expect(measured.violations, measured.violations.join('\n')).toEqual([])
  })

  test('Check 1/4 (real host page sizing): slow cold open exercises real SQLite readHistory tail sizing', async () => {
    // Cold-opens Atlas with real host SQLite readHistory sizing over the shaped link and delayed older pages.
    test.setTimeout(120_000)
    const measured = await runWithSamplingRetry('[real-host-page-sizing] ', async () => {
      await switchToNotebookSettled(client.page)
      await reloadReady(client)
      host.proxy.setShaping(true)
      try {
        const priorHist = host.events.filter((e) => e.event === 'history.request').length
        const priorReplies = host.events.length
        const subGate = await openAtlasGated(host, client.page, true, false, true)
        await observeRendererWindow(client.page, 750)
        const open = await finishSlowOpen(host, client.page, subGate, {
          priorHist,
          scenarioName: 'real-host-page-sizing',
          delaysMs: [900, 900, 900],
          matchSegment: false
        })
        const tailReply =
          host.events
            .slice(priorReplies)
            .find((e) => e.event === 'history.reply' && e.detail?.direction === 'tail')?.detail ??
          null
        return { tailReply, ...open }
      } finally {
        host.proxy.setShaping(false)
        host.releaseAllPending()
      }
    })
    recordSummary('check-1-real-host-sizing', { ...measured.result, ...measured })
    expect(measured.violations, measured.violations.join('\n')).toEqual([])
  })
})
