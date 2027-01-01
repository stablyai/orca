// Self-test proving slow-chat-observer's 4 mandatory small-fake cases, 50ms retry, and Check 7b invariants.
import { describe, expect, it } from 'vitest'
import {
  computeMaxSampleGapMs,
  evaluateFastBaselineOpen,
  evaluateSlowChatOpen,
  runWithSamplingRetry,
  type TranscriptFrame
} from './slow-chat-evaluator'

const mk = (ms: number, over: Partial<TranscriptFrame> = {}): TranscriptFrame => ({
  ms,
  reason: 'timer',
  hasTranscript: true,
  topGap: 24,
  middleGap: 16,
  bottomGap: 24,
  maxGapAnywhere: 24,
  scrollTop: 400,
  folds: [],
  rowKeys: [],
  rowTops: {},
  scheduledFailureKeys: [],
  skeletonVisible: false,
  loadingLabels: [],
  latestSpacingPx: null,
  workerErrorVisible: false,
  workerDockText: ['3 running'],
  needsYouPillShown: false,
  needsYouRowVisible: false,
  ...over
})

const rows = (rowTops: Record<string, number>, folds: { key: string; count: number }[] = []) => ({
  rowKeys: Object.keys(rowTops),
  rowTops,
  folds
})

describe('evaluateSlowChatOpen & evaluateFastBaselineOpen', () => {
  it('Fakes 1–3: empty pane, fold mutation 9->57, and visible row jump FAIL Checks 1 & 3', () => {
    const empty = [0, 20, 40, 60, 80].map((ms) =>
      mk(ms, { hasTranscript: false, topGap: 900, bottomGap: 900, maxGapAnywhere: 900 })
    )
    const missing = evaluateSlowChatOpen(empty, { scenarioName: 'fake-1', openSettledMs: 80 })
    expect(missing).toMatchObject({ emptyPaneFrames: 5, peakGapAnywhere: 900 })
    expect(missing.violations.some((v) => v.includes('Check 1'))).toBe(true)
    expect(evaluateSlowChatOpen([], { openSettledMs: 80 }).violations[0]).toContain('0 frames')

    const mut = evaluateSlowChatOpen(
      [0, 25, 50].map((ms) =>
        mk(
          ms,
          rows({ 'row-quiet': 120, 'fold-a': 200 }, [{ key: 'fold-a', count: ms < 50 ? 9 : 57 }])
        )
      ),
      { scenarioName: 'fake-2', openSettledMs: 50 }
    )
    expect(mut.foldMutations).toEqual([{ key: 'fold-a', counts: [9, 57] }])
    expect(mut.violations.some((v) => v.includes('Check 3') && v.includes('9 -> 57'))).toBe(true)

    const jump = evaluateSlowChatOpen(
      [
        mk(0, rows({ 'row-quiet': 40, 'row-tail': 120 })),
        mk(20, rows({ 'row-quiet': 40, 'row-tail': 120 })),
        mk(40, rows({ 'row-older': 20, 'row-quiet': 180, 'row-tail': 260 }))
      ],
      { scenarioName: 'fake-3', openSettledMs: 40 }
    )
    expect(jump.rowJumps).toMatchObject([{ key: 'row-quiet', deltaPx: 140 }])
    expect(jump.violations.some((v) => v.includes('Check 3 (row jump)'))).toBe(true)
  })

  it('Fake 4: pulsing skeleton -> full page with zero jump + post-open live update PASSES', () => {
    const six = ['s1', 's2', 's3', 's4', 's5', 's6']
    const tops = { s1: 20, s2: 80, s3: 140, s4: 200, s5: 260, s6: 320, quiet: 400, fold: 480 }
    const page = { ...rows(tops, [{ key: 'fold', count: 61 }]), scheduledFailureKeys: six }
    const skel = {
      topGap: 16,
      bottomGap: 16,
      maxGapAnywhere: 16,
      skeletonVisible: true,
      loadingLabels: ['loading-skeleton']
    }
    const frames: TranscriptFrame[] = [
      ...Array.from({ length: 25 }, (_, i) => mk(i * 20, skel)),
      mk(500, page),
      mk(520, page),
      mk(540, {
        ...page,
        rowKeys: [...page.rowKeys, 'live-q'],
        rowTops: {
          ...Object.fromEntries(Object.entries(tops).map(([k, v]) => [k, v - 80])),
          'live-q': 520
        },
        folds: [{ key: 'fold', count: 62 }],
        needsYouRowVisible: true
      })
    ]
    const ok = evaluateSlowChatOpen(frames, {
      scenarioName: 'fake-4',
      preCurrentMs: 480,
      openSettledMs: 520
    })
    expect(ok).toMatchObject({ maxSampleGapMs: 20, peakGapAnywhere: 24, violations: [] })
  })

  it('Sampling retry: single >50ms gap retries once; double >50ms gap fails without masking product failures', async () => {
    const passGaps = [68, 34]
    expect(
      await runWithSamplingRetry('[p] ', async (a) => ({
        maxSampleGapMs: passGaps[a - 1]!,
        productViolations: []
      }))
    ).toMatchObject({ attempts: 2, retried: true, couldNotMeasure: false, violations: [] })
    const failGaps = [66, 58]
    const out = await runWithSamplingRetry('[f] ', async (a) => ({
      maxSampleGapMs: failGaps[a - 1]!,
      productViolations: ['[f] Check 1: blank gap 712px > 80px']
    }))
    expect(out).toMatchObject({ attempts: 2, couldNotMeasure: true })
    expect(out.violations[0]).toContain('could not measure')
    expect(out.violations).toContain('[f] Check 1: blank gap 712px > 80px')
    expect(computeMaxSampleGapMs([mk(0), mk(90)])).toBe(90)
    expect(computeMaxSampleGapMs([mk(0), mk(90, { longTaskMs: 82 })])).toBe(8)
  })

  it('Check 7b: catches disappearing row, fold mutation past 1.5s, >3px move, and below-suffix insert; accepts steady older prepend', () => {
    const okRpcs = { botChatOpen: 1, subscribeOpen: 1, historyRequest: 1, workerDockSubscribe: 1 }
    const f9 = [{ key: 'row-127', count: 9 }]
    const tail = rows({ 'read-catalog': 636, 'row-127': 676 }, f9)
    const vanished = evaluateFastBaselineOpen(
      [
        mk(0, rows({ 'read-catalog': 662, 'row-127': 702 }, f9)),
        mk(200, tail),
        mk(700, rows({ 'row-127': 676 }, f9)),
        mk(1520, rows({ 'row-127': 676 }, [{ key: 'row-127', count: 48 }]))
      ],
      { settleMs: 200, rpcCounts: okRpcs }
    )
    expect(vanished.foldMutations).toEqual([{ key: 'row-127', counts: [9, 48] }])
    expect(vanished.productViolations[0]).toContain('disappearedRow:read-catalog@700ms')
    expect(vanished.productViolations[0]).toContain('foldCount:row-127:9->48')
    const above = rows({ 'row-86': 592, 'read-catalog': 636, 'row-127': 676 }, [
      { key: 'row-86', count: 39 },
      ...f9
    ])
    expect(
      evaluateFastBaselineOpen([mk(0, tail), mk(200, tail), mk(800, above), mk(2200, above)], {
        settleMs: 200,
        rpcCounts: okRpcs
      }).productViolations
    ).toEqual([])
    const bad = evaluateFastBaselineOpen(
      [
        mk(200, tail),
        mk(800, rows({ 'read-catalog': 636, 'row-injected': 656, 'row-127': 686 }, f9))
      ],
      { settleMs: 200, rpcCounts: okRpcs }
    )
    expect(bad.productViolations[0]).toContain('rowMove:row-127:676->686@800ms')
    expect(bad.productViolations[0]).toContain('insertedBelowSuffix:row-injected@656>=636')
  })
})
