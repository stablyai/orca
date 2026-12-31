// Pure invariant evaluators for slow paired Home Chat E2E and the 4-fake unit self-test.

export const MAX_BLANK_GAP_PX = 80
export const MIN_LOADING_DWELL_MS = 400
export const MAX_SAMPLE_GAP_MS = 50
export const MAX_ROW_JUMP_PX = 3

export type VisibleFold = { key: string; count: number }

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
}

export type LoadingEpisode = {
  startMs: number
  endMs: number | null
  dwellMs: number | null
  labels: string[]
}
export type LoadingSignSummary = {
  maxSimultaneousLabels: number
  minSpacingPx: number | null
  completedDwellMs: number[]
  minCompletedDwellMs: number | null
  episodes: LoadingEpisode[]
  flashCount: number
}
export type RowJump = { key: string; fromTop: number; toTop: number; deltaPx: number; ms: number }
export type FoldMutation = { key: string; counts: number[] }
export type OpenEvaluationOptions = {
  scenarioName?: string
  preCurrentMs?: number
  openSettledMs: number
  checkSamplingRate?: boolean
  maxBlankGapPx?: number
  minDwellMs?: number
  maxSampleGapMs?: number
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

export function computeMaxSampleGapMs(frames: readonly TranscriptFrame[]): number | null {
  if (frames.length === 0) {
    return null
  }
  let maxGap = Math.max(0, frames[0]!.ms)
  for (let i = 1; i < frames.length; i += 1) {
    maxGap = Math.max(maxGap, frames[i]!.ms - frames[i - 1]!.ms)
  }
  return maxGap
}

export function analyzeLoadingSign(
  frames: readonly TranscriptFrame[],
  endMs?: number
): LoadingSignSummary {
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

export function evaluateSlowChatOpen(
  frames: readonly TranscriptFrame[],
  options: OpenEvaluationOptions
) {
  const prefix = options.scenarioName ? `[${options.scenarioName}] ` : ''
  const maxBlankGapPx = options.maxBlankGapPx ?? MAX_BLANK_GAP_PX
  const minDwellMs = options.minDwellMs ?? MIN_LOADING_DWELL_MS
  const maxSampleGapLimit = options.maxSampleGapMs ?? MAX_SAMPLE_GAP_MS
  const violations: string[] = []
  const maxSampleGapMs = computeMaxSampleGapMs(frames)
  const emptyPaneFrames = frames.filter((f) => !f.hasTranscript).length

  if (frames.length === 0) {
    violations.push(`${prefix}Check 1: 0 frames sampled — observer captured no frames`)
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
      violations
    }
  }

  if (
    options.checkSamplingRate !== false &&
    maxSampleGapMs !== null &&
    maxSampleGapMs > maxSampleGapLimit
  ) {
    violations.push(
      `${prefix}Sampling coverage: max sample gap ${maxSampleGapMs}ms > ${maxSampleGapLimit}ms`
    )
  }

  const peakGapAnywhere = Math.max(...frames.map((f) => f.maxGapAnywhere))
  const peakTopGap = Math.max(...frames.map((f) => f.topGap))
  const peakBottomGap = Math.max(...frames.map((f) => f.bottomGap))
  const peakMiddleGap = Math.max(...frames.map((f) => f.middleGap))
  if (peakGapAnywhere > maxBlankGapPx) {
    violations.push(
      `${prefix}Check 1: blank gap ${peakGapAnywhere}px (top=${peakTopGap}, mid=${peakMiddleGap}, bot=${peakBottomGap}, emptyFrames=${emptyPaneFrames}) > ${maxBlankGapPx}px`
    )
  }

  const loading = analyzeLoadingSign(frames, options.preCurrentMs)
  if (loading.maxSimultaneousLabels > 1) {
    violations.push(`${prefix}Check 2: ${loading.maxSimultaneousLabels} simultaneous loading signs`)
  }
  if (loading.minSpacingPx !== null && loading.minSpacingPx < 0) {
    violations.push(`${prefix}Check 2: negative latest-loading spacing ${loading.minSpacingPx}px`)
  }
  if (loading.flashCount > 0) {
    violations.push(
      `${prefix}Check 2: loading sign flashed ${loading.flashCount} time(s), episodes=${JSON.stringify(loading.episodes)}`
    )
  }
  if (loading.minCompletedDwellMs !== null && loading.minCompletedDwellMs < minDwellMs) {
    violations.push(
      `${prefix}Check 2: loading sign dwell ${loading.minCompletedDwellMs}ms < ${minDwellMs}ms`
    )
  }

  const openFrames = frames.filter((f) => f.hasTranscript && f.ms <= options.openSettledMs)
  const foldHistory = new Map<string, number[]>()
  const bottomFoldSeries: number[] = []
  for (const frame of openFrames) {
    for (const fold of frame.folds) {
      const hist = foldHistory.get(fold.key) ?? []
      if (hist.at(-1) !== fold.count) {
        hist.push(fold.count)
        foldHistory.set(fold.key, hist)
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
  for (const mut of foldMutations) {
    violations.push(
      `${prefix}Check 3: visible fold "${mut.key}" count mutated during open (${mut.counts.join(' -> ')})`
    )
  }

  const transcriptFrames = frames.filter((f) => f.hasTranscript)
  const rowJumps: RowJump[] = []
  let allowedNewestMoves = 1
  for (let i = 1; i < transcriptFrames.length; i += 1) {
    const prev = transcriptFrames[i - 1]!
    const curr = transcriptFrames[i]!
    const jumps: RowJump[] = []
    for (const [key, currTop] of Object.entries(curr.rowTops)) {
      const prevTop = prev.rowTops[key]
      if (prevTop !== undefined && Math.abs(currTop - prevTop) > MAX_ROW_JUMP_PX) {
        jumps.push({
          key,
          fromTop: prevTop,
          toTop: currTop,
          deltaPx: currTop - prevTop,
          ms: curr.ms
        })
      }
    }
    if (jumps.length === 0) {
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
    rowJumps.push(jumps[0]!)
  }
  if (rowJumps.length > 0) {
    const first = rowJumps[0]!
    violations.push(
      `${prefix}Check 3 (row jump): visible row "${first.key}" jumped ${first.deltaPx}px (${first.fromTop} -> ${first.toTop}) at ${first.ms}ms (${rowJumps.length} jump frame(s))`
    )
  }

  const sawEarlierLabel = openFrames.some((f) => f.loadingLabels.some((l) => /earlier/i.test(l)))
  if (sawEarlierLabel) {
    violations.push(`${prefix}Check 4: "Loading earlier messages" appeared during initial open`)
  }

  const sixFailureFrame = transcriptFrames.find((f) => new Set(f.scheduledFailureKeys).size >= 6)
  const sixFailuresDumpedMidOpen =
    sixFailureFrame !== undefined &&
    transcriptFrames.some(
      (f) =>
        f.ms < sixFailureFrame.ms && f.rowKeys.length > 0 && f.scheduledFailureKeys.length === 0
    )
  if (sixFailuresDumpedMidOpen) {
    violations.push(
      `${prefix}Check 6: sudden mid-open dump of 6 historical scheduled failures at ${sixFailureFrame!.ms}ms after real rows were already shown`
    )
  }

  return {
    frames: frames.length,
    maxSampleGapMs,
    peakGapAnywhere,
    emptyPaneFrames,
    loading,
    foldMutations,
    rowJumps,
    sawEarlierLabel,
    sixFailuresDumpedMidOpen,
    violations
  }
}
