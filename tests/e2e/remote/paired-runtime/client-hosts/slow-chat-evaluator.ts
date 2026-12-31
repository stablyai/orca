// Pure invariant evaluators for slow paired Home Chat E2E and the 4-fake unit self-test.

export const MAX_BLANK_GAP_PX = 80
export const MIN_LOADING_DWELL_MS = 400
export const MAX_SAMPLE_GAP_MS = 50
export const MAX_ROW_JUMP_PX = 3

export type VisibleFold = { key: string; count: number }
export type RowJump = { key: string; fromTop: number; toTop: number; deltaPx: number; ms: number }
export type FoldMutation = { key: string; counts: number[] }
export type LoadingEpisode = {
  startMs: number
  endMs: number | null
  dwellMs: number | null
  labels: string[]
}
export type SamplingMeasuredResult = { maxSampleGapMs: number | null; productViolations: string[] }

export type TranscriptFrame = {
  ms: number
  reason: 'paint' | 'timer' | 'mutation' | 'selection'
  hasTranscript: boolean
  topGap: number
  middleGap: number
  bottomGap: number
  maxGapAnywhere: number
  scrollTop: number
  foldCounts: number[]
  folds: VisibleFold[]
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

export type OpenEvaluationOptions = {
  scenarioName?: string
  preCurrentMs?: number
  openSettledMs: number
  checkSamplingRate?: boolean
  maxBlankGapPx?: number
  minDwellMs?: number
  maxSampleGapMs?: number
}

export async function runWithSamplingRetry<T extends SamplingMeasuredResult>(
  label: string,
  runOnce: (attempt: number) => Promise<T>,
  maxSampleGapLimit = MAX_SAMPLE_GAP_MS
) {
  const exceeded = (r: T) => r.maxSampleGapMs === null || r.maxSampleGapMs > maxSampleGapLimit
  let attempts = 1
  let result = await runOnce(attempts)
  if (exceeded(result)) {
    attempts = 2
    result = await runOnce(attempts)
  }
  const couldNotMeasure = exceeded(result)
  const violations = couldNotMeasure
    ? [
        `${label}could not measure: max sample gap ${String(result.maxSampleGapMs)}ms > ${maxSampleGapLimit}ms after ${attempts} attempts`,
        ...result.productViolations
      ]
    : [...result.productViolations]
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

export function computeMaxSampleGapMs(
  frames: readonly TranscriptFrame[],
  raw = false
): number | null {
  if (frames.length === 0) {
    return null
  }
  let maxGap = Math.max(0, frames[0]!.ms)
  for (let i = 1; i < frames.length; i += 1) {
    const dt = frames[i]!.ms - frames[i - 1]!.ms
    maxGap = Math.max(maxGap, raw ? dt : Math.max(0, dt - (frames[i]!.longTaskMs ?? 0)))
  }
  return maxGap
}

export function analyzeLoadingSign(frames: readonly TranscriptFrame[], endMs?: number) {
  const scoped = frames.filter((f) => f.hasTranscript && (endMs === undefined || f.ms <= endMs))
  let maxSimultaneousLabels = 0
  let minSpacingPx: number | null = null
  const episodes: LoadingEpisode[] = []
  let active: LoadingEpisode | null = null
  for (const frame of scoped) {
    maxSimultaneousLabels = Math.max(maxSimultaneousLabels, frame.loadingLabels.length)
    if (frame.latestSpacingPx !== null) {
      minSpacingPx =
        minSpacingPx === null
          ? frame.latestSpacingPx
          : Math.min(minSpacingPx, frame.latestSpacingPx)
    }
    const visible = frame.loadingLabels.length > 0
    if (visible && !active) {
      active = { startMs: frame.ms, endMs: null, dwellMs: null, labels: [...frame.loadingLabels] }
      episodes.push(active)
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
  const maxSampleGapMs = computeMaxSampleGapMs(frames)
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
  return { maxSampleGapMs, productViolations, ...s }
}

export function evaluateSlowChatOpen(
  frames: readonly TranscriptFrame[],
  options: OpenEvaluationOptions
) {
  const prefix = options.scenarioName ? `[${options.scenarioName}] ` : ''
  const maxBlankGapPx = options.maxBlankGapPx ?? MAX_BLANK_GAP_PX
  const minDwellMs = options.minDwellMs ?? MIN_LOADING_DWELL_MS
  const maxSampleGapLimit = options.maxSampleGapMs ?? MAX_SAMPLE_GAP_MS
  const productViolations: string[] = []
  const maxSampleGapMs = computeMaxSampleGapMs(frames)
  const emptyPaneFrames = frames.filter((f) => !f.hasTranscript).length
  const flag = (cond: boolean, msg: string) => cond && productViolations.push(`${prefix}${msg}`)
  if (frames.length === 0) {
    flag(true, 'Check 1: 0 frames sampled — observer captured no frames')
    return {
      frames: 0,
      maxSampleGapMs: null,
      peakGapAnywhere: null,
      emptyPaneFrames: 0,
      loading: analyzeLoadingSign([]),
      foldMutations: [],
      rowJumps: [],
      sawEarlierLabel: false,
      sixFailuresDumpedMidOpen: false,
      productViolations,
      violations: [...productViolations]
    }
  }
  const peak = (fn: (f: TranscriptFrame) => number) => Math.max(...frames.map(fn))
  const peakGapAnywhere = peak((f) => f.maxGapAnywhere)
  flag(
    peakGapAnywhere > maxBlankGapPx,
    `Check 1: blank gap ${peakGapAnywhere}px (top=${peak((f) => f.topGap)}, mid=${peak((f) => f.middleGap)}, bot=${peak((f) => f.bottomGap)}, emptyFrames=${emptyPaneFrames}) > ${maxBlankGapPx}px`
  )
  const loading = analyzeLoadingSign(frames, options.preCurrentMs)
  const preFrames =
    options.preCurrentMs === undefined
      ? frames
      : frames.filter((f) => f.ms <= options.preCurrentMs!)
  for (const v of evaluateLoadingTrigger('open', preFrames, false, minDwellMs).productViolations) {
    flag(true, v.replace('Check 2 (open): ', 'Check 2: '))
  }

  const openFrames = frames.filter((f) => f.hasTranscript && f.ms <= options.openSettledMs)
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
  const foldMutations: FoldMutation[] = [...foldHistory.entries()]
    .filter(([, counts]) => counts.length >= 2)
    .map(([key, counts]) => ({ key, counts }))
  if (foldMutations.length === 0 && bottomFoldSeries.length >= 2) {
    foldMutations.push({ key: 'visible-fold', counts: bottomFoldSeries })
  }
  for (const m of foldMutations) {
    flag(
      true,
      `Check 3: visible fold "${m.key}" count mutated during open (${m.counts.join(' -> ')})`
    )
  }

  const transcriptFrames = frames.filter((f) => f.hasTranscript)
  const rowJumps: RowJump[] = []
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
    const isNewest =
      currLast !== undefined &&
      !prev.rowKeys.includes(currLast) &&
      (curr.needsYouRowVisible || curr.ms > options.openSettledMs)
    if (isNewest && allowedNewestMoves > 0) {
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

  const gapFailed =
    options.checkSamplingRate !== false &&
    maxSampleGapMs !== null &&
    maxSampleGapMs > maxSampleGapLimit
  const violations = gapFailed
    ? [
        `${prefix}could not measure: max sample gap ${maxSampleGapMs}ms > ${maxSampleGapLimit}ms`,
        ...productViolations
      ]
    : [...productViolations]

  return {
    frames: frames.length,
    maxSampleGapMs,
    rawMaxSampleGapMs: computeMaxSampleGapMs(frames, true),
    peakGapAnywhere,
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
