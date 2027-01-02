// Stacked loading-design / Check 6 / Check 7a slow paired Home Chat E2E checks (lands with loading design and #97899).
import { rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from '@stablyai/playwright-test'
import type { PairedElectronClient } from '../remote/paired-runtime/client-hosts/paired-electron-client'
import type {
  SlowChatHost,
  SubscribeGate
} from '../remote/paired-runtime/client-hosts/slow-chat-host'
import * as j from '../remote/paired-runtime/client-hosts/slow-chat-journey-driver'
import * as obs from '../remote/paired-runtime/client-hosts/slow-chat-observer'

// Check 7a (owned by #97899): steady-state (>4s) enforces idle+2,000ms; first 4s allows idle+3,500ms
// only for the known initial 4x256 KiB fast-link trade-off (still logged distinctly so it is never hidden).
const CHECK_7A_REST_BUDGET_MS = 2_000
const CHECK_7A_START_BUDGET_MS = 3_500
const CHECK_7A_START_WINDOW_MS = 4_000

test.describe('slow paired Home Chat open (loading design & upload shaping)', () => {
  let host: SlowChatHost
  let client: PairedElectronClient
  let tempRoot: string

  test.beforeAll(async ({ browserName: _b }, testInfo) => {
    void _b
    // Boots the paired test host, bundles the host entry, and launches hidden Electron once.
    test.setTimeout(180_000)
    ;({ host, client, tempRoot } = await j.bootSlowChatJourney(testInfo, 'SlowChatLoadingLab'))
  })

  test.afterAll(async () => {
    await client?.dispose().catch(() => undefined)
    await host?.dispose().catch(() => undefined)
  })

  test('Check 1 (blank pane), Check 4 (fixed-small-page earlier label), Check 6 (six historical failures) across fixed-seed scenarios', async () => {
    // Runs both fixed-seed segmented slow-open timetables checking full loading-design invariants.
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
        await j.waitForLoadingSign(client.page, 5_000)
        if (!((await j.latestFrame(client.page))?.skeletonVisible ?? false)) {
          await j.selectVisibleRow(client.page, sc.selectHoldMs)
          await j.waitForLoadingSign(client.page, 6_000)
        }
        await obs.observeRendererWindow(client.page, Math.min(400, sc.currentDelayMs))
        return j.finishSlowOpen(host, client.page, subGate, {
          priorHist,
          scenarioName: sc.name,
          delaysMs: sc.pageDelaysMs,
          matchSegment: true,
          frameTag: `loading-design-checks-1-4-6-${sc.name}-att${attempt}`
        })
      })
      scenarios.push({ scenario: sc.name, ...m.result, ...m })
      violations.push(...m.violations)
    }
    j.recordSummary('loading-design-checks-1-4-6', { scenarios, violations })
    expect(violations, violations.join('\n')).toEqual([])
  })

  test('Check 1/3 (real host page sizing): cold open pre-tail empty pane and cold-mount settle', async () => {
    // Cold-opens Atlas over the shaped link and asserts pre-tail empty pane and cold-mount settle.
    test.setTimeout(120_000)
    const m = await obs.runWithSamplingRetry('[real-host-cold-full] ', async (att) => {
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
          scenarioName: 'real-host-cold-full',
          delaysMs: [900, 900, 900],
          matchSegment: false,
          frameTag: `loading-design-real-host-cold-att${att}`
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
    j.recordSummary('loading-design-real-host-cold', { ...m.result, ...m })
    expect(m.violations, m.violations.join('\n')).toEqual([])
  })

  test('Check 2 (loading design): reconnect dip and Needs you pill dwell/flash', async () => {
    // Exercises reconnect drop protection and Needs you pill dwell/flash triggers sequentially.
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
    const finish = async (label: string, tag: string, sub?: SubscribeGate, forbidDrop = false) => {
      const frames = await obs.stopTranscriptObserver(client.page)
      j.recordFrames(tag, frames)
      const res = obs.evaluateLoadingTrigger(label, frames, forbidDrop)
      sub?.emitCurrent({ withWorkerDock: false })
      await j.switchToNotebookSettled(client.page)
      return res
    }
    const openWait = async (gateTail = false) => {
      const sub = await j.openAtlasGated(host, client.page, true, gateTail)
      expect(await j.waitForLoadingSign(client.page)).toBe(true)
      return sub
    }

    await run('reconnectDip', 'reconnect dip', async (att) => {
      const subB1 = await openWait()
      const subB2P = host.waitForSubscribe(
        (g) => g.sessionId === host.atlasSessionId && g.id > subB1.id,
        15_000
      )
      subB1.disconnect()
      const subB2 = await subB2P
      await j.waitForLoadingSign(client.page, 6_000)
      await obs.observeRendererWindow(client.page, 400)
      return finish('reconnect dip', `loading-design-check-2-reconnect-att${att}`, subB2, true)
    })

    const pillLoc = client.page.locator('[data-native-chat-needs-you-island][data-shown="true"]')
    const warmWithPill = async () => {
      host.setWaitingNeedsYouPill(false)
      await j.warmFullTranscript(host, client)
      await obs.clickSidebarBot(client.page, 'Atlas')
      await j.mustPoll(() => j.hasFullOffscreenTranscript(client.page), 20_000)
      host.setWaitingNeedsYouPill(true)
      await j.mustPoll(() => pillLoc.isVisible(), 15_000)
      host.setWaitingNeedsYouPill(false)
      await j.mustPoll(async () => !(await pillLoc.isVisible()), 15_000)
      await j.switchToNotebookSettled(client.page)
    }
    await warmWithPill()

    await run('needsYouPill', 'Needs you pill', async (att) => {
      if (att > 1) {
        await warmWithPill()
      }
      // Gate tail history so the kept full transcript stays mounted while waiting.
      const subD = await openWait(true)
      await j.mustPoll(() => j.hasFullOffscreenTranscript(client.page), 10_000)
      expect(await j.selectVisibleRow(client.page, 260)).toBe(true)
      await j.waitForLoadingSign(client.page)
      host.setWaitingNeedsYouPill(true)
      const pillShown = await obs.waitObserverFrame(client.page, 'needsYouPill', 10_000)
      await obs.observeRendererWindow(client.page, 350)
      host.setWaitingNeedsYouPill(false)
      await obs.waitObserverFrame(client.page, 'needsYouPillCleared', 10_000)
      await obs.observeRendererWindow(client.page, 300)
      const res = await finish('Needs you pill', `loading-design-check-2-pill-att${att}`, subD)
      host.releaseAllPending()
      if (!pillShown) {
        res.productViolations.push(
          'Check 2 (Needs you pill): coverage failed — offscreen Needs you pill never appeared'
        )
      }
      return { pillShown, ...res }
    })

    j.recordSummary('loading-design-check-2', { triggerResults, violations })
    expect(violations, violations.join('\n')).toEqual([])
  })

  test('Check 7a: small 10-row reads across 15MB upload over shaped 350KB/s 110ms link', async () => {
    // Owned by #97899: 15MB upload at 350KB/s takes ~43s across the shaped TCP proxy.
    test.setTimeout(120_000)
    const uploadFile = path.join(tempRoot, 'slow-chat-15mb-upload.bin')
    writeFileSync(uploadFile, Buffer.alloc(15 * 1024 * 1024, 0x5a))
    host.setPolicy({ gated: false, includeWorkerDockOnCurrent: false, useRealHostSizing: false })
    host.proxy.setShaping(true)
    try {
      const idle = await j.probeTenRowHistory(
        client.page,
        client.environmentId,
        host.atlasSessionId
      )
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
      await j.mustPoll(
        () => uploadSettled || host.proxy.getStats().upstreamBytes - bytesBefore >= 500_000,
        15_000
      )
      const firstDataAt = Date.now()
      while (!uploadSettled && host.proxy.getStats().upstreamBytes - bytesBefore < 14_500_000) {
        const probe = await j.probeTenRowHistory(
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
          await obs.observeRendererWindow(client.page, Math.max(150, 1_000 - probe.elapsedMs))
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
      j.recordSummary('check-7a-upload-hol', {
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
})
