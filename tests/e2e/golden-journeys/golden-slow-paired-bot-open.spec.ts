// Permanent slow paired Home Chat Electron E2E journey (zero production source patches or shipping hooks).
import { expect, test } from '@stablyai/playwright-test'
import type { PairedElectronClient } from '../remote/paired-runtime/client-hosts/paired-electron-client'
import type {
  SlowChatHost,
  SubscribeGate
} from '../remote/paired-runtime/client-hosts/slow-chat-host'
import * as j from '../remote/paired-runtime/client-hosts/slow-chat-journey-driver'
import * as obs from '../remote/paired-runtime/client-hosts/slow-chat-observer'

test.describe('slow paired Home Chat open', () => {
  let host: SlowChatHost
  let client: PairedElectronClient

  test.beforeAll(async ({ browserName: _b }, testInfo) => {
    void _b
    // Boots the paired test host, bundles the host entry, and launches hidden Electron once.
    test.setTimeout(180_000)
    ;({ host, client } = await j.bootSlowChatJourney(testInfo))
  })
  test.afterAll(async () => {
    await client?.dispose().catch(() => undefined)
    await host?.dispose().catch(() => undefined)
  })

  test('Check 2 (selection & clearance) & Check 3 (folds & jumps) across fixed-seed multi-timetable scenarios', async () => {
    // Runs both fixed-seed segmented slow-open timetables end to end.
    test.setTimeout(180_000)
    const violations: string[] = []
    const scenarios: Record<string, unknown>[] = []
    for (const [idx, sc] of j.buildFixedSeedTimetables().entries()) {
      const m = await obs.runWithSamplingRetry(`[${sc.name}] `, async (attempt) => {
        if (idx > 0 || attempt > 1) {
          await j.reloadReady(client)
          await j.warmAtlasNineUpdateTail(host, client.page)
        }
        const priorHist = host.events.filter((e) => e.event === 'history.request').length
        const subGate = await j.openAtlasGated(host, client.page)
        expect(await j.waitForLoadingSign(client.page, 5_000), `${sc.name}: loading sign`).toBe(
          true
        )
        if (!((await j.latestFrame(client.page))?.skeletonVisible ?? false)) {
          expect(await j.selectVisibleRow(client.page, sc.selectHoldMs), `${sc.name}: select`).toBe(
            true
          )
          expect(await j.waitForLoadingSign(client.page, 6_000), `${sc.name}: post-select`).toBe(
            true
          )
        }
        await obs.observeRendererWindow(client.page, Math.min(400, sc.currentDelayMs))
        return j.finishSlowOpen(host, client.page, subGate, {
          priorHist,
          scenarioName: sc.name,
          delaysMs: sc.pageDelaysMs,
          matchSegment: true,
          checks: ['check2', 'check3'],
          frameTag: `check-3-${sc.name}-att${attempt}`
        })
      })
      scenarios.push({ scenario: sc.name, ...m.result, ...m })
      violations.push(...m.violations)
    }
    j.recordSummary('checks-2sel-3', { scenarios, violations })
    expect(violations, violations.join('\n')).toEqual([])
  })

  test('Check 2 (loading line clearance & spacing): fast settle, hide/show pane, and scrolled-up clearance', async () => {
    // Exercises fast settle, hide/show pane, and full-transcript scrolled-up clearance sequentially.
    test.setTimeout(120_000)
    const violations: string[] = []
    const triggerResults: Record<string, unknown> = {}
    const run = async (
      key: string,
      label: string,
      fn: (a: number) => Promise<{ maxSampleGapMs: number | null; productViolations: string[] }>
    ) => {
      const m = await obs.runWithSamplingRetry(`Check 2 (${label}): `, fn)
      triggerResults[key] = { ...m.result, ...m }
      violations.push(...m.violations)
    }
    const finish = async (label: string, tag: string, sub?: SubscribeGate) => {
      const frames = await obs.stopTranscriptObserver(client.page)
      j.recordFrames(tag, frames)
      const res = obs.evaluateLoadingTrigger(label, frames, false)
      sub?.emitCurrent({ withWorkerDock: false })
      await j.switchToNotebookSettled(client.page)
      return res
    }
    const openWait = async (gateTail = false) => {
      const sub = await j.openAtlasGated(host, client.page, true, gateTail)
      expect(await j.waitForLoadingSign(client.page)).toBe(true)
      return sub
    }
    await run('fastSettle', 'fast settle', async (att) => {
      ;(await openWait()).emitCurrent({ withWorkerDock: false })
      await obs.observeRendererWindow(client.page, 600)
      return finish('fast settle', `check-2-fast-settle-att${att}`)
    })
    await run('hideShowPane', 'hide/show pane', async (att) => {
      const sub1 = await openWait()
      await obs.stopTranscriptObserver(client.page)
      await j.switchToNotebookSettled(client.page)
      await obs.observeRendererWindow(client.page, 150)
      const sub2P = host.waitForSubscribe(
        (g) => g.sessionId === host.atlasSessionId && g.id > sub1.id,
        15_000
      )
      await obs.startTranscriptObserver(client.page, { clickSidebarBot: 'Atlas' })
      const sub2 = await sub2P
      await j.waitForLoadingSign(client.page)
      await obs.observeRendererWindow(client.page, 700)
      return finish('hide/show pane', `check-2-hide-show-att${att}`, sub2)
    })
    await j.warmFullTranscript(host, client)
    await run('scrolledUpClearance', 'scrolled-up clearance', async (att) => {
      if (att > 1) {
        await j.warmFullTranscript(host, client)
      }
      const subS = await openWait(true)
      await j.mustPoll(() => j.hasFullOffscreenTranscript(client.page), 10_000)
      await obs.observeRendererWindow(client.page, 450)
      const scrolled = await client.page.evaluate(() => {
        const sc = [...document.querySelectorAll<HTMLElement>('[data-native-chat-scroll]')].find(
          (e) => e.getBoundingClientRect().height > 0 && e.scrollTop > 40
        )
        return sc ? ((sc.scrollTop = Math.max(0, sc.scrollTop - 30)), true) : false
      })
      expect(scrolled, 'Full transcript scroller was not scrollable').toBe(true)
      await obs.observeRendererWindow(client.page, 300)
      const res = await finish('scrolled-up clearance', `check-2-scrolled-up-att${att}`, subS)
      host.releaseAllPending()
      return res
    })
    j.recordSummary('check-2-clearance', { triggerResults, violations })
    expect(violations, violations.join('\n')).toEqual([])
  })

  test('Check 5: real 15s pre-auth worker-dock dial timeout retries cleanly to 3 running workers', async () => {
    // Waits out the real 15,000ms dialRemoteRuntimeSubscription startup timer plus 5,000ms retry backoff.
    test.setTimeout(150_000)
    const m = await obs.runWithSamplingRetry('Check 5: ', async (att) => {
      const priorDock = host.events.filter((e) => e.event === 'workerDock.subscribe').length
      const sub = await j.openAtlasGated(host, client.page)
      const preAuthP = host.armPreAuthDockGate()
      sub.emitCurrent({ withWorkerDock: true })
      const probe = await j.probeTenRowHistory(
        client.page,
        client.environmentId,
        host.atlasSessionId
      )
      expect(probe.ok && probe.rows > 0, 'Concurrent 10-row read failed').toBe(true)
      const preAuthObs = await preAuthP
      expect(preAuthObs.timedOutByClient).toBe(true)
      expect(
        preAuthObs.heldMs,
        `Real 15s timer did not run (${preAuthObs.heldMs}ms)`
      ).toBeGreaterThanOrEqual(14_500)
      const retryGate = await host.waitForWorkerDock((g) => g.attempt > priorDock, 20_000)
      retryGate.emitRunningWorkers(3)
      expect(await obs.waitObserverFrame(client.page, 'worker3', 10_000)).toBe(true)
      const frames = await obs.stopTranscriptObserver(client.page)
      j.recordFrames(`check-5-worker-dock-att${att}`, frames)
      const err = frames.find((f) => f.workerErrorVisible)
      await j.switchToNotebookSettled(client.page)
      return {
        preAuthObs,
        concurrentProbe: probe,
        retryAttempt: retryGate.attempt,
        maxSampleGapMs: obs.computeMaxSampleGapMs(frames),
        workerErrorAtMs: err?.ms ?? null,
        productViolations: err
          ? [`Check 5: false "Workers couldn't load" shown at ${err.ms}ms`]
          : []
      }
    })
    j.recordSummary('check-5-worker-dock', { ...m.result, ...m })
    expect(m.violations, m.violations.join('\n')).toEqual([])
  })

  test('Check 7b: warm short-page fast paired Home Chat keeps shown rows steady and bounded RPCs', async () => {
    // Reopens a warm 10-row short page and watches 2,000ms past settle (beyond the 1.5s calm fold timer).
    test.setTimeout(90_000)
    const m = await obs.runWithSamplingRetry('Check 7b: ', async (att) => {
      host.proxy.setShaping(false)
      await j.reloadReady(client)
      await j.warmAtlasNineUpdateTail(host, client.page)
      host.setPolicy({ gated: false, includeWorkerDockOnCurrent: true, useRealHostSizing: false })
      const eventsBefore = host.events.length
      const clickedAt = Date.now()
      await obs.startTranscriptObserver(client.page, { clickSidebarBot: 'Atlas' })
      await j.mustPoll(async () => {
        const l = await j.latestFrame(client.page)
        return Boolean(
          l?.hasTranscript &&
          l.rowKeys.length > 0 &&
          l.loadingLabels.length === 0 &&
          l.workerDockText.some((t) => /3/.test(t)) &&
          !l.workerErrorVisible
        )
      }, 15_000)
      const settleMs = Date.now() - clickedAt
      await obs.observeRendererWindow(client.page, 2_000)
      const frames = await obs.stopTranscriptObserver(client.page)
      j.recordFrames(`check-7b-fast-baseline-att${att}`, frames)
      const countEv = (name: string, atlasOnly = true) =>
        host.events
          .slice(eventsBefore)
          .filter(
            (e) => e.event === name && (!atlasOnly || e.detail?.sessionId === host.atlasSessionId)
          ).length
      return obs.evaluateFastBaselineOpen(frames, {
        settleMs,
        rpcCounts: {
          botChatOpen: countEv('bots.chat.open'),
          subscribeOpen: countEv('subscribe.open'),
          historyRequest: countEv('history.request'),
          workerDockSubscribe: countEv('workerDock.subscribe', false)
        }
      })
    })
    j.recordSummary('check-7b-fast-baseline', { ...m.result, ...m })
    expect(m.violations, m.violations.join('\n')).toEqual([])
  })

  test('Check 1/4 (real host page sizing): slow cold open fills first page without post-paint blank or earlier-page fetch', async () => {
    // Cold-opens Atlas with real SQLite readHistory tail sizing over the shaped link.
    test.setTimeout(120_000)
    const m = await obs.runWithSamplingRetry('[real-host-page-sizing] ', async (att) => {
      await j.switchToNotebookSettled(client.page)
      await j.reloadReady(client)
      host.proxy.setShaping(true)
      try {
        const priorHist = host.events.filter((e) => e.event === 'history.request').length
        const priorReplies = host.events.length
        const subGate = await j.openAtlasGated(host, client.page, true, false, true)
        await obs.observeRendererWindow(client.page, 750)
        const open = await j.finishSlowOpen(host, client.page, subGate, {
          priorHist,
          scenarioName: 'real-host-page-sizing',
          delaysMs: [900, 900, 900],
          matchSegment: false,
          checks: ['check2', 'check4'],
          frameTag: `check-1-real-host-sizing-att${att}`
        })
        const tailReply =
          host.events
            .slice(priorReplies)
            .find((e) => e.event === 'history.reply' && e.detail?.direction === 'tail')?.detail ??
          null
        const p = '[real-host-page-sizing] '
        const productViolations = [
          ...open.productViolations,
          tailReply?.hasOlder !== false &&
            `${p}Check 1/4: tail hasOlder=${String(tailReply?.hasOlder)} (count=${String(tailReply?.count)})`,
          open.releasedOlderPages > 0 &&
            `${p}Check 4: requested ${open.releasedOlderPages} older page(s)`,
          (open.postFirstRowPeakGapPx === null ||
            open.postFirstRowPeakGapPx > obs.MAX_BLANK_GAP_PX) &&
            `${p}Check 1: post-first-row blank ${String(open.postFirstRowPeakGapPx)}px (${open.postFirstRowBlankOverLimitMs}ms) > ${obs.MAX_BLANK_GAP_PX}px`,
          open.postFirstRowBlankOverLimitMs > 0 &&
            `${p}Check 1: post-first-row blank lasted ${open.postFirstRowBlankOverLimitMs}ms`
        ].filter((v): v is string => typeof v === 'string')
        return { tailReply, ...open, productViolations }
      } finally {
        host.proxy.setShaping(false)
        host.releaseAllPending()
      }
    })
    j.recordSummary('check-1-real-host-sizing', { ...m.result, ...m })
    expect(m.violations, m.violations.join('\n')).toEqual([])
  })
})
