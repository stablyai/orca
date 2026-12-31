// Self-test proving slow-chat-observer's 4 mandatory small-fake cases and 50ms retry semantics.
import { describe, expect, it } from 'vitest'
import {
  computeMaxSampleGapMs,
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
  foldCounts: [],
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

describe('evaluateSlowChatOpen — 4 small-fake proofs', () => {
  it('Fake 1: empty pane (missing transcript or 0 frames) FAILS Check 1', () => {
    const empty = [0, 20, 40, 60, 80].map((ms) =>
      mk(ms, { hasTranscript: false, topGap: 900, bottomGap: 900, maxGapAnywhere: 900 })
    )
    const missing = evaluateSlowChatOpen(empty, { scenarioName: 'fake-1', openSettledMs: 80 })
    expect(missing.emptyPaneFrames).toBe(5)
    expect(missing.peakGapAnywhere).toBe(900)
    expect(missing.violations.some((v) => v.includes('Check 1'))).toBe(true)
    expect(
      evaluateSlowChatOpen([], { openSettledMs: 80 }).violations.some((v) => v.includes('0 frames'))
    ).toBe(true)
  })

  it('Fake 2: fold count mutating 9 -> 57 during open FAILS Check 3 (generic, not hardcoded)', () => {
    const frames = [0, 25, 50].map((ms) => {
      const count = ms < 50 ? 9 : 57
      return mk(ms, {
        rowKeys: ['row-quiet', 'fold-a'],
        rowTops: { 'row-quiet': 120, 'fold-a': 200 },
        foldCounts: [count],
        folds: [{ key: 'fold-a', count }]
      })
    })
    const res = evaluateSlowChatOpen(frames, { scenarioName: 'fake-2', openSettledMs: 50 })
    expect(res.foldMutations).toEqual([{ key: 'fold-a', counts: [9, 57] }])
    expect(res.violations.some((v) => v.includes('Check 3') && v.includes('9 -> 57'))).toBe(true)
  })

  it('Fake 3: visible row jumping vertically during slow open FAILS Check 3 (row jump)', () => {
    const frames = [
      mk(0, { rowKeys: ['row-quiet', 'row-tail'], rowTops: { 'row-quiet': 40, 'row-tail': 120 } }),
      mk(20, { rowKeys: ['row-quiet', 'row-tail'], rowTops: { 'row-quiet': 40, 'row-tail': 120 } }),
      mk(40, {
        rowKeys: ['row-older', 'row-quiet', 'row-tail'],
        rowTops: { 'row-older': 20, 'row-quiet': 180, 'row-tail': 260 }
      })
    ]
    const res = evaluateSlowChatOpen(frames, { scenarioName: 'fake-3', openSettledMs: 40 })
    expect(res.rowJumps).toMatchObject([{ key: 'row-quiet', deltaPx: 140 }])
    expect(res.violations.some((v) => v.includes('Check 3 (row jump)'))).toBe(true)
  })

  it('Fake 4: good open (pulsing skeleton -> full page at once with zero jump + post-open live update) PASSES', () => {
    const six = ['s1', 's2', 's3', 's4', 's5', 's6']
    const tops = { s1: 20, s2: 80, s3: 140, s4: 200, s5: 260, s6: 320, quiet: 400, fold: 480 }
    const page = {
      rowKeys: [...six, 'quiet', 'fold'],
      rowTops: tops,
      scheduledFailureKeys: six,
      foldCounts: [61],
      folds: [{ key: 'fold', count: 61 }]
    }
    const frames: TranscriptFrame[] = [
      ...Array.from({ length: 25 }, (_, i) =>
        mk(i * 20, {
          topGap: 16,
          bottomGap: 16,
          maxGapAnywhere: 16,
          skeletonVisible: true,
          loadingLabels: ['loading-skeleton']
        })
      ),
      mk(500, page),
      mk(520, page),
      mk(540, {
        ...page,
        rowKeys: [...page.rowKeys, 'live-q'],
        rowTops: {
          ...Object.fromEntries(Object.entries(tops).map(([k, v]) => [k, v - 80])),
          'live-q': 520
        },
        foldCounts: [62],
        folds: [{ key: 'fold', count: 62 }],
        needsYouRowVisible: true
      })
    ]
    expect(
      evaluateSlowChatOpen(frames, {
        scenarioName: 'fake-4',
        preCurrentMs: 480,
        openSettledMs: 520
      })
    ).toMatchObject({
      maxSampleGapMs: 20,
      peakGapAnywhere: 24,
      foldMutations: [],
      rowJumps: [],
      sixFailuresDumpedMidOpen: false,
      violations: []
    })
  })

  it('Sampling retry: single >50ms gap retries once and passes when retry is <=50ms', async () => {
    const gaps = [68, 34]
    expect(
      await runWithSamplingRetry('[retry-pass] ', async (a) => ({
        maxSampleGapMs: gaps[a - 1]!,
        productViolations: []
      }))
    ).toMatchObject({ attempts: 2, retried: true, couldNotMeasure: false, violations: [] })
  })

  it('Sampling retry: double >50ms gap fails with "could not measure" without masking product failures', async () => {
    const gaps = [66, 58]
    const out = await runWithSamplingRetry('[retry-fail] ', async (a) => ({
      maxSampleGapMs: gaps[a - 1]!,
      productViolations: ['[retry-fail] Check 1: blank gap 712px > 80px']
    }))
    expect(out).toMatchObject({ attempts: 2, couldNotMeasure: true })
    expect(out.violations[0]).toContain('could not measure')
    expect(out.violations).toContain('[retry-fail] Check 1: blank gap 712px > 80px')
    // Unblocked throttling (longTaskMs=0) fails >50ms; an app longtask does not falsely blame the sampler.
    expect(computeMaxSampleGapMs([mk(0), mk(90)])).toBe(90)
    expect(computeMaxSampleGapMs([mk(0), mk(90, { longTaskMs: 82 })])).toBe(8)
  })
})
