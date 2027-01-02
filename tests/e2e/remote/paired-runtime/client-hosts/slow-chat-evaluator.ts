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
  return {
    result,
    attempts,
    retried: attempts > 1,
    couldNotMeasure,
    violations: [
      ...(couldNotMeasure
        ? [
            `${label}could not measure: max sample gap ${String(result.maxSampleGapMs)}ms > ${maxSampleGapLimit}ms after ${attempts} attempts`
          ]
        : []),
      ...result.productViolations
    ]
  }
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
) =>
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
        (m, f, i) =>
          Math.max(
            m,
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
  for (const f of frames) {
    if (!f.hasTranscript || (endMs !== undefined && f.ms > endMs)) {
      continue
    }
    maxSimultaneousLabels = Math.max(maxSimultaneousLabels, f.loadingLabels.length)
    if (f.latestSpacingPx !== null) {
      minSpacingPx =
        minSpacingPx === null ? f.latestSpacingPx : Math.min(minSpacingPx, f.latestSpacingPx)
    }
    const visible = f.loadingLabels.length > 0
    if (visible && !active) {
      episodes.push(
        (active = { startMs: f.ms, endMs: null, dwellMs: null, labels: [...f.loadingLabels] })
      )
    } else if (!visible && active) {
      active.endMs = f.ms
      active.dwellMs = f.ms - active.startMs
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
      `negative latest-loading spacing ${s.minSpacingPx}px`,
    forbidDrop &&
      (s.flashCount > 0 || s.completedDwellMs.length > 0) &&
      `dropped while waiting (${JSON.stringify(s.episodes)})`,
    !forbidDrop && s.flashCount > 0 && `loading sign flashed ${s.flashCount} time(s)`,
    !forbidDrop &&
      s.minCompletedDwellMs !== null &&
      s.minCompletedDwellMs < minDwellMs &&
      `dwell ${s.minCompletedDwellMs}ms < ${minDwellMs}ms`
  ]
    .filter((m): m is string => typeof m === 'string')
    .map((m) => `Check 2 (${label}): ${m}`)
  return { maxSampleGapMs: computeMaxSampleGapMs(frames), productViolations, ...s }
}

export type SlowChatOpenCheck = 'check1' | 'check2' | 'check3' | 'check4' | 'check6'
export type FastBaselineRpcCounts = Record<
  'botChatOpen' | 'subscribeOpen' | 'historyRequest' | 'workerDockSubscribe',
  number
>

function collectFoldMutations(frames: readonly TranscriptFrame[], includeBottomSeries = false) {
  const hist = new Map<string, number[]>()
  const bottomSeries: number[] = []
  for (const f of frames) {
    for (const { key, count } of f.folds) {
      const h = hist.get(key) ?? []
      if (h.at(-1) !== count) {
        hist.set(key, [...h, count])
      }
    }
    const bottom = f.folds.at(-1)
    if (includeBottomSeries && bottom !== undefined && bottomSeries.at(-1) !== bottom.count) {
      bottomSeries.push(bottom.count)
    }
  }
  const mutations = [...hist.entries()]
    .filter(([, counts]) => counts.length >= 2)
    .map(([key, counts]) => ({ key, counts }))
  if (includeBottomSeries && mutations.length === 0 && bottomSeries.length >= 2) {
    mutations.push({ key: 'visible-fold', counts: bottomSeries })
  }
  return mutations
}

export function evaluateFastBaselineOpen(
  frames: readonly TranscriptFrame[],
  { settleMs, rpcCounts }: { settleMs: number; rpcCounts: FastBaselineRpcCounts }
) {
  const tx = frames.filter((f) => f.hasTranscript && f.rowKeys.length > 0)
  const tail = frames.filter((f) => f.hasTranscript && f.ms >= settleMs)
  const reasons = new Set<string>()
  const [gone, moved, badInsert] = [new Set<string>(), new Set<string>(), new Set<string>()]
  const once = (s: Set<string>, k: string, tag: string) => !s.has(k) && (s.add(k), reasons.add(tag))

  if (tx.length === 0 || tail.length === 0) {
    reasons.add('0 post-settle frames sampled')
  } else {
    const [first, settled] = [tx[0]!, tail[0]!]
    const checkMove = (k: string, a: number | undefined, b: number | undefined, ms: number) =>
      a !== undefined &&
      b !== undefined &&
      Math.abs(b - a) > MAX_ROW_JUMP_PX &&
      once(moved, k, `rowMove:${k}:${a}->${b}@${ms}ms`)
    for (const f of tx) {
      first.rowKeys.forEach(
        (k) => !f.rowKeys.includes(k) && once(gone, k, `disappearedRow:${k}@${f.ms}ms`)
      )
    }
    const baseKeys = new Set(settled.rowKeys)
    const baseVals = settled.rowKeys
      .map((k) => settled.rowTops[k])
      .filter((v): v is number => v !== undefined)
    const minTop = baseVals.length > 0 ? Math.min(...baseVals) : null
    tail.forEach((f, i) => {
      if (f.loadingLabels.length > 0) {
        reasons.add(`loadingLabels:${f.loadingLabels.join('|')}`)
      }
      if (f.workerErrorVisible) {
        reasons.add('workerErrorVisible')
      }
      if (Math.abs(f.scrollTop - settled.scrollTop) > MAX_ROW_JUMP_PX) {
        reasons.add(`scrollTop:${settled.scrollTop}->${f.scrollTop}`)
      }
      settled.rowKeys.forEach((k) => {
        if (!f.rowKeys.includes(k)) {
          once(gone, k, `disappearedRow:${k}@${f.ms}ms`)
        }
        checkMove(k, settled.rowTops[k], f.rowTops[k], f.ms)
      })
      if (i > 0) {
        Object.entries(f.rowTops).forEach(([k, top]) =>
          checkMove(k, tail[i - 1]!.rowTops[k], top, f.ms)
        )
      }
      if (minTop !== null) {
        f.rowKeys.forEach(
          (k) =>
            !baseKeys.has(k) &&
            f.rowTops[k] !== undefined &&
            f.rowTops[k]! >= minTop &&
            once(badInsert, k, `insertedBelowSuffix:${k}@${f.rowTops[k]}>=${minTop}`)
        )
      }
    })
  }
  const foldMutations = collectFoldMutations(tx)
  foldMutations.forEach((m) => reasons.add(`foldCount:${m.key}:${m.counts.join('->')}`))
  const bounceReasons = [...reasons]
  return {
    settleMs,
    frames: frames.length,
    maxSampleGapMs: computeMaxSampleGapMs(frames),
    rpcCounts,
    foldMutations,
    bounceReasons,
    productViolations: [
      rpcCounts.subscribeOpen > 1 && `Check 7b: subscribeOpen ${rpcCounts.subscribeOpen} > 1`,
      rpcCounts.historyRequest > 2 && `Check 7b: historyRequest ${rpcCounts.historyRequest} > 2`,
      rpcCounts.workerDockSubscribe > 1 &&
        `Check 7b: workerDockSubscribe ${rpcCounts.workerDockSubscribe} > 1`,
      bounceReasons.length > 0 && `Check 7b bounced (${bounceReasons.join('; ')})`
    ].filter((v): v is string => typeof v === 'string')
  }
}

export function evaluateSlowChatOpen(
  frames: readonly TranscriptFrame[],
  {
    scenarioName,
    preCurrentMs,
    openSettledMs,
    checks
  }: {
    scenarioName?: string
    preCurrentMs?: number
    openSettledMs: number
    checks?: readonly SlowChatOpenCheck[]
  }
) {
  const activeChecks = new Set<SlowChatOpenCheck>(
    checks ?? ['check1', 'check2', 'check3', 'check4', 'check6']
  )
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
    activeChecks.has('check1') && peakGapAnywhere !== null && peakGapAnywhere > MAX_BLANK_GAP_PX,
    `Check 1: blank gap ${peakGapAnywhere}px for ${blankOverLimitMs}ms (top=${peak((f) => f.topGap)}, mid=${peak((f) => f.middleGap)}, bot=${peak((f) => f.bottomGap)}, emptyFrames=${emptyPaneFrames}) > ${MAX_BLANK_GAP_PX}px`
  )
  const preFrames = preCurrentMs === undefined ? frames : frames.filter((f) => f.ms <= preCurrentMs)
  const loading = analyzeLoadingSign(frames, preCurrentMs)
  if (!empty && activeChecks.has('check2')) {
    evaluateLoadingTrigger('open', preFrames, false).productViolations.forEach((v) =>
      flag(true, v.replace('Check 2 (open): ', 'Check 2: '))
    )
  }

  const openFrames = frames.filter((f) => f.hasTranscript && f.ms <= openSettledMs)
  const foldMutations = collectFoldMutations(openFrames, true)
  if (activeChecks.has('check3')) {
    foldMutations.forEach((m) =>
      flag(
        true,
        `Check 3: visible fold "${m.key}" count mutated during open (${m.counts.join(' -> ')})`
      )
    )
  }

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
  if (activeChecks.has('check3') && rowJumps.length > 0) {
    const j = rowJumps[0]!
    flag(
      true,
      `Check 3 (row jump): visible row "${j.key}" jumped ${j.deltaPx}px (${j.fromTop} -> ${j.toTop}) at ${j.ms}ms (${rowJumps.length} jump frame(s))`
    )
  }

  const sawEarlierLabel = openFrames.some((f) => f.loadingLabels.some((l) => /earlier/i.test(l)))
  flag(
    activeChecks.has('check4') && sawEarlierLabel,
    'Check 4: "Loading earlier messages" appeared during initial open'
  )

  const sixFailureFrame = transcriptFrames.find((f) => new Set(f.scheduledFailureKeys).size >= 6)
  const sixFailuresDumpedMidOpen =
    sixFailureFrame !== undefined &&
    transcriptFrames.some(
      (f) =>
        f.ms < sixFailureFrame.ms && f.rowKeys.length > 0 && f.scheduledFailureKeys.length === 0
    )
  flag(
    activeChecks.has('check6') && sixFailuresDumpedMidOpen,
    `Check 6: sudden mid-open dump of 6 historical scheduled failures at ${sixFailureFrame?.ms ?? 0}ms after real rows were already shown`
  )

  const gapFailed = maxSampleGapMs !== null && maxSampleGapMs > MAX_SAMPLE_GAP_MS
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
    violations: [
      ...(gapFailed
        ? [
            `${prefix}could not measure: max sample gap ${maxSampleGapMs}ms > ${MAX_SAMPLE_GAP_MS}ms`
          ]
        : []),
      ...productViolations
    ]
  }
}
