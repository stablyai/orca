// Pure invariant evaluators for slow paired Home Chat E2E and the 4-fake unit self-test.

export const MAX_BLANK_GAP_PX = 80
export const MIN_LOADING_DWELL_MS = 400
export const MAX_SAMPLE_GAP_MS = 50
export const MAX_ROW_JUMP_PX = 3

export type TranscriptFrame = {
  ms: number
  reason: 'paint' | 'timer' | 'mutation' | 'selection'
  hasTranscript: boolean
  topGap: number
  middleGap: number
  bottomGap: number
  maxGapAnywhere: number
  scrollTop: number
  folds: { key: string; count: number }[]
  rowKeys: string[]
  rowTops: Record<string, number>
  scheduledFailureKeys: string[]
  skeletonVisible: boolean
  loadingLabels: string[]
  latestSpacingPx: number | null
  workerErrorVisible: boolean
  workerDockText: string[]
  needsYouPillShown: boolean
  needsYouRowVisible: boolean
  longTaskMs?: number
}

export async function runWithSamplingRetry<
  T extends { maxSampleGapMs: number | null; productViolations: string[] }
>(label: string, runOnce: (attempt: number) => Promise<T>, maxSampleGapLimit = MAX_SAMPLE_GAP_MS) {
  const exceeded = (r: T) => r.maxSampleGapMs === null || r.maxSampleGapMs > maxSampleGapLimit
  let result = await runOnce(1)
  const attempts = exceeded(result) ? ((result = await runOnce(2)), 2) : 1
  const couldNotMeasure = exceeded(result)
  const violations = [
    ...(couldNotMeasure
      ? [
          `${label}could not measure: max sample gap ${String(result.maxSampleGapMs)}ms > ${maxSampleGapLimit}ms after ${attempts} attempts`
        ]
      : []),
    ...result.productViolations
  ]
  return { result, attempts, retried: attempts > 1, couldNotMeasure, violations }
}

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export const computeBlankOverLimitMs = (
  frames: readonly TranscriptFrame[],
  limit = MAX_BLANK_GAP_PX
): number =>
  frames.reduce(
    (ms, f, i) =>
      i > 0 && frames[i - 1]!.maxGapAnywhere > limit
        ? ms + Math.max(0, f.ms - frames[i - 1]!.ms)
        : ms,
    0
  )

export const computeMaxSampleGapMs = (frames: readonly TranscriptFrame[]): number | null =>
  frames.length === 0
    ? null
    : frames.reduce(
        (maxGap, f, i) =>
          Math.max(
            maxGap,
            i === 0
              ? Math.max(0, f.ms)
              : Math.max(0, f.ms - frames[i - 1]!.ms - (f.longTaskMs ?? 0))
          ),
        0
      )

export function analyzeLoadingSign(frames: readonly TranscriptFrame[], endMs?: number) {
  let maxSimultaneousLabels = 0
  let minSpacingPx: number | null = null
  const episodes: {
    startMs: number
    endMs: number | null
    dwellMs: number | null
    labels: string[]
  }[] = []
  let active: (typeof episodes)[number] | null = null
  for (const frame of frames) {
    if (!frame.hasTranscript || (endMs !== undefined && frame.ms > endMs)) {
      continue
    }
    maxSimultaneousLabels = Math.max(maxSimultaneousLabels, frame.loadingLabels.length)
    if (frame.latestSpacingPx !== null) {
      minSpacingPx =
        minSpacingPx === null
          ? frame.latestSpacingPx
          : Math.min(minSpacingPx, frame.latestSpacingPx)
    }
    const visible = frame.loadingLabels.length > 0
    if (visible && !active) {
      episodes.push(
        (active = {
          startMs: frame.ms,
          endMs: null,
          dwellMs: null,
          labels: [...frame.loadingLabels]
        })
      )
    } else if (!visible && active) {
      active.endMs = frame.ms
      active.dwellMs = frame.ms - active.startMs
      active = null
    }
  }
  const completedDwellMs = episodes.map((e) => e.dwellMs).filter((d): d is number => d !== null)
  return {
    maxSimultaneousLabels,
    minSpacingPx,
    completedDwellMs,
    minCompletedDwellMs: completedDwellMs.length > 0 ? Math.min(...completedDwellMs) : null,
    episodes,
    flashCount: Math.max(0, episodes.length - 1)
  }
}

export function evaluateLoadingTrigger(
  label: string,
  frames: readonly TranscriptFrame[],
  forbidDrop = false,
  minDwellMs = MIN_LOADING_DWELL_MS
) {
  const s = analyzeLoadingSign(frames)
  const productViolations = [
    s.maxSimultaneousLabels > 1 && `${s.maxSimultaneousLabels} simultaneous loading signs`,
    s.minSpacingPx !== null &&
      s.minSpacingPx < 0 &&
      `negative latest-loading spacing ${String(s.minSpacingPx)}px`,
    forbidDrop &&
      (s.flashCount > 0 || s.completedDwellMs.length > 0) &&
      `dropped while waiting (${JSON.stringify(s.episodes)})`,
    !forbidDrop && s.flashCount > 0 && `loading sign flashed ${s.flashCount} time(s)`,
    !forbidDrop &&
      s.minCompletedDwellMs !== null &&
      s.minCompletedDwellMs < minDwellMs &&
      `dwell ${String(s.minCompletedDwellMs)}ms < ${minDwellMs}ms`
  ]
    .filter((m): m is string => typeof m === 'string')
    .map((m) => `Check 2 (${label}): ${m}`)
  return { maxSampleGapMs: computeMaxSampleGapMs(frames), productViolations, ...s }
}

export function evaluateSlowChatOpen(
  frames: readonly TranscriptFrame[],
  options: { scenarioName?: string; preCurrentMs?: number; openSettledMs: number }
) {
  const { scenarioName, preCurrentMs, openSettledMs } = options
  const prefix = scenarioName ? `[${scenarioName}] ` : ''
  const productViolations: string[] = []
  const maxSampleGapMs = computeMaxSampleGapMs(frames)
  const emptyPaneFrames = frames.filter((f) => !f.hasTranscript).length
  const flag = (cond: boolean, msg: string) => cond && productViolations.push(`${prefix}${msg}`)
  const empty = frames.length === 0
  flag(empty, 'Check 1: 0 frames sampled — observer captured no frames')
  const peak = (fn: (f: TranscriptFrame) => number) => (empty ? 0 : Math.max(...frames.map(fn)))
  const peakGapAnywhere = empty ? null : peak((f) => f.maxGapAnywhere)
  const blankOverLimitMs = computeBlankOverLimitMs(frames)
  flag(
    peakGapAnywhere !== null && peakGapAnywhere > MAX_BLANK_GAP_PX,
    `Check 1: blank gap ${peakGapAnywhere}px for ${blankOverLimitMs}ms (top=${peak((f) => f.topGap)}, mid=${peak((f) => f.middleGap)}, bot=${peak((f) => f.bottomGap)}, emptyFrames=${emptyPaneFrames}) > ${MAX_BLANK_GAP_PX}px`
  )
  const preFrames = preCurrentMs === undefined ? frames : frames.filter((f) => f.ms <= preCurrentMs)
  const loading = analyzeLoadingSign(frames, preCurrentMs)
  if (!empty) {
    evaluateLoadingTrigger('open', preFrames, false).productViolations.forEach((v) =>
      flag(true, v.replace('Check 2 (open): ', 'Check 2: '))
    )
  }

  const openFrames = frames.filter((f) => f.hasTranscript && f.ms <= openSettledMs)
  const foldHistory = new Map<string, number[]>()
  const bottomFoldSeries: number[] = []
  for (const frame of openFrames) {
    for (const { key, count } of frame.folds) {
      const hist = foldHistory.get(key) ?? []
      if (hist.at(-1) !== count) {
        hist.push(count)
        foldHistory.set(key, hist)
      }
    }
    const bottom = frame.folds.at(-1)
    if (bottom !== undefined && bottomFoldSeries.at(-1) !== bottom.count) {
      bottomFoldSeries.push(bottom.count)
    }
  }
  const foldMutations = [...foldHistory.entries()]
    .filter(([, counts]) => counts.length >= 2)
    .map(([key, counts]) => ({ key, counts }))
  if (foldMutations.length === 0 && bottomFoldSeries.length >= 2) {
    foldMutations.push({ key: 'visible-fold', counts: bottomFoldSeries })
  }
  foldMutations.forEach((m) =>
    flag(
      true,
      `Check 3: visible fold "${m.key}" count mutated during open (${m.counts.join(' -> ')})`
    )
  )

  const transcriptFrames = frames.filter((f) => f.hasTranscript)
  const rowJumps: { key: string; fromTop: number; toTop: number; deltaPx: number; ms: number }[] =
    []
  let allowedNewestMoves = 1
  for (let i = 1; i < transcriptFrames.length; i += 1) {
    const [prev, curr] = [transcriptFrames[i - 1]!, transcriptFrames[i]!]
    const hit = Object.entries(curr.rowTops).find(
      ([k, top]) =>
        prev.rowTops[k] !== undefined && Math.abs(top - prev.rowTops[k]!) > MAX_ROW_JUMP_PX
    )
    if (!hit) {
      continue
    }
    const currLast = curr.rowKeys.at(-1)
    if (
      currLast !== undefined &&
      !prev.rowKeys.includes(currLast) &&
      (curr.needsYouRowVisible || curr.ms > openSettledMs) &&
      allowedNewestMoves > 0
    ) {
      allowedNewestMoves -= 1
      continue
    }
    const [key, toTop] = hit
    const fromTop = prev.rowTops[key]!
    rowJumps.push({ key, fromTop, toTop, deltaPx: toTop - fromTop, ms: curr.ms })
  }
  if (rowJumps.length > 0) {
    const j = rowJumps[0]!
    flag(
      true,
      `Check 3 (row jump): visible row "${j.key}" jumped ${j.deltaPx}px (${j.fromTop} -> ${j.toTop}) at ${j.ms}ms (${rowJumps.length} jump frame(s))`
    )
  }

  const sawEarlierLabel = openFrames.some((f) => f.loadingLabels.some((l) => /earlier/i.test(l)))
  flag(sawEarlierLabel, 'Check 4: "Loading earlier messages" appeared during initial open')

  const sixFailureFrame = transcriptFrames.find((f) => new Set(f.scheduledFailureKeys).size >= 6)
  const sixFailuresDumpedMidOpen =
    sixFailureFrame !== undefined &&
    transcriptFrames.some(
      (f) =>
        f.ms < sixFailureFrame.ms && f.rowKeys.length > 0 && f.scheduledFailureKeys.length === 0
    )
  flag(
    sixFailuresDumpedMidOpen,
    `Check 6: sudden mid-open dump of 6 historical scheduled failures at ${sixFailureFrame?.ms ?? 0}ms after real rows were already shown`
  )

  const gapFailed = maxSampleGapMs !== null && maxSampleGapMs > MAX_SAMPLE_GAP_MS
  const violations = [
    ...(gapFailed
      ? [`${prefix}could not measure: max sample gap ${maxSampleGapMs}ms > ${MAX_SAMPLE_GAP_MS}ms`]
      : []),
    ...productViolations
  ]
  const first = frames.find((f) => f.hasTranscript && f.rowKeys.length > 0)
  const postFrames = first ? frames.slice(frames.indexOf(first)) : []
  return {
    frames: frames.length,
    maxSampleGapMs,
    peakGapAnywhere,
    blankOverLimitMs,
    firstRowAtMs: first?.ms ?? null,
    postFirstRowPeakGapPx:
      postFrames.length > 0 ? Math.max(...postFrames.map((f) => f.maxGapAnywhere)) : null,
    postFirstRowBlankOverLimitMs: computeBlankOverLimitMs(postFrames),
    emptyPaneFrames,
    loading,
    foldMutations,
    rowJumps,
    sawEarlierLabel,
    sixFailuresDumpedMidOpen,
    productViolations,
    violations
  }
}
