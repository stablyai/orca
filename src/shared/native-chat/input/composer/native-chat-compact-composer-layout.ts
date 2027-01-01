export type NativeChatCompactComposerMode = 'standard' | 'compact' | 'expanded'

export type NativeChatCompactComposerMeasurements = {
  /** Inner width of the composer body row in px; null before measurement. */
  readonly containerWidthPx: number | null
  /** Combined width of inline leading/trailing controls and gaps in px; null before measurement. */
  readonly inlineChromeWidthPx: number | null
  /** Measured natural text/content height excluding CSS min-height in px; null before measurement. */
  readonly contentHeightPx: number | null
  /** Measured DOM scrollHeight of the editor element in px for max-height overflow detection. */
  readonly scrollHeightPx?: number | null
  /** Height ceiling for a single visual line (line height + vertical padding + tolerance). */
  readonly singleLineMaxHeightPx: number | null
  /** Measured width of single-paragraph content plus horizontal padding in px; null when multiline or unmeasured. */
  readonly singleLineContentWidthPx: number | null
  /** Configured maximum editor height in px for scroll detection; null when uncapped/unmeasured. */
  readonly maxHeightPx?: number | null
}

export type NativeChatCompactComposerInput = {
  readonly settingEnabled: boolean
  readonly isDockedChat: boolean
  readonly draft: string
  /** True while IME composition owns provisional DOM text not yet reflected in `draft`. */
  readonly isComposing?: boolean
  readonly hasAttachments: boolean
  readonly hasReplyQuote: boolean
  readonly isDictating: boolean
  readonly hasGoalMode?: boolean
  readonly hasHeaderHint?: boolean
  readonly hasDraftNotSaved?: boolean
  readonly measurements: NativeChatCompactComposerMeasurements
}

export type NativeChatCompactComposerState = {
  readonly mode: NativeChatCompactComposerMode
  /** Latches expanded after soft-wrap until text shrinks past hysteresis or clears. */
  readonly wrapLatched: boolean
  /** Width available to inline single-line text in compact mode (container - chrome). */
  readonly inlineAvailableWidthPx: number | null
  /** True when content height exceeds the composer's max height cap and scrolls internally. */
  readonly scrollsInternally: boolean
}

export type ScopedInlineChromeWidth = {
  readonly scopeKey: string
  readonly widthPx: number
}

/** Returns the cached inline chrome width only when it belongs to the active draft scope. */
export function readScopedInlineChromeWidth(
  cached: ScopedInlineChromeWidth | null,
  scopeKey: string
): number | null {
  return cached !== null &&
    cached.scopeKey === scopeKey &&
    Number.isFinite(cached.widthPx) &&
    cached.widthPx >= 0
    ? cached.widthPx
    : null
}

/** Updates the scoped inline chrome width cache for the active draft scope, clearing stale cross-scope entries. */
export function writeScopedInlineChromeWidth(
  cached: ScopedInlineChromeWidth | null,
  scopeKey: string,
  measuredWidthPx: number | null
): ScopedInlineChromeWidth | null {
  if (measuredWidthPx !== null && Number.isFinite(measuredWidthPx) && measuredWidthPx >= 0) {
    return { scopeKey, widthPx: measuredWidthPx }
  }
  return cached !== null && cached.scopeKey === scopeKey ? cached : null
}

export const DEFAULT_INLINE_CHROME_WIDTH_PX = 160
export const MIN_COMPACT_INLINE_TEXT_WIDTH_PX = 160
export const COMPACT_SHRINK_HYSTERESIS_PX = 24

const FALLBACK_SINGLE_LINE_MAX_HEIGHT_PX = 40
const SINGLE_LINE_HEIGHT_TOLERANCE_RATIO = 0.4

export const INITIAL_COMPACT_COMPOSER_STATE: NativeChatCompactComposerState = {
  mode: 'standard',
  wrapLatched: false,
  inlineAvailableWidthPx: null,
  scrollsInternally: false
}

export function computeSingleLineMaxHeightPx(
  lineHeightPx: number,
  verticalPaddingPx: number
): number {
  if (!Number.isFinite(lineHeightPx) || lineHeightPx <= 0) {
    return FALLBACK_SINGLE_LINE_MAX_HEIGHT_PX
  }
  const padding =
    Number.isFinite(verticalPaddingPx) && verticalPaddingPx >= 0 ? verticalPaddingPx : 0
  return lineHeightPx + padding + lineHeightPx * SINGLE_LINE_HEIGHT_TOLERANCE_RATIO
}

/** Excludes CSS min-height so tall touch targets or small terminal fonts never false-wrap single lines. */
export function resolveEditorContentHeightPx(input: {
  readonly childrenSpanHeightPx: number | null
  readonly verticalPaddingPx: number
  readonly offsetHeightPx: number
  readonly scrollHeightPx: number
  readonly minHeightPx: number | null
}): number | null {
  const padding =
    Number.isFinite(input.verticalPaddingPx) && input.verticalPaddingPx >= 0
      ? input.verticalPaddingPx
      : 0
  if (
    input.childrenSpanHeightPx !== null &&
    Number.isFinite(input.childrenSpanHeightPx) &&
    input.childrenSpanHeightPx > 0
  ) {
    return input.childrenSpanHeightPx + padding
  }
  const boxHeight = Math.max(input.offsetHeightPx, input.scrollHeightPx)
  if (!Number.isFinite(boxHeight) || boxHeight <= 0) {
    return null
  }
  if (
    input.minHeightPx !== null &&
    Number.isFinite(input.minHeightPx) &&
    input.minHeightPx > 0 &&
    boxHeight <= input.minHeightPx
  ) {
    return null
  }
  return boxHeight
}

function resolveInlineAvailableWidthPx(
  measurements: NativeChatCompactComposerMeasurements,
  previousInlineWidthPx: number | null
): number | null {
  const { containerWidthPx, inlineChromeWidthPx } = measurements
  if (containerWidthPx === null || !Number.isFinite(containerWidthPx) || containerWidthPx <= 0) {
    return previousInlineWidthPx
  }
  const chrome =
    inlineChromeWidthPx !== null && Number.isFinite(inlineChromeWidthPx) && inlineChromeWidthPx > 0
      ? inlineChromeWidthPx
      : DEFAULT_INLINE_CHROME_WIDTH_PX
  return Math.max(0, containerWidthPx - chrome)
}

function isScrollingInternally(measurements: NativeChatCompactComposerMeasurements): boolean {
  const { contentHeightPx, scrollHeightPx, maxHeightPx } = measurements
  if (
    maxHeightPx === null ||
    maxHeightPx === undefined ||
    !Number.isFinite(maxHeightPx) ||
    maxHeightPx <= 0
  ) {
    return false
  }
  const candidates = [contentHeightPx, scrollHeightPx].filter(
    (value): value is number => value !== null && value !== undefined && Number.isFinite(value)
  )
  return candidates.some((height) => height > maxHeightPx)
}

function hasHardExpansionTrigger(
  input: NativeChatCompactComposerInput,
  inlineAvailableWidthPx: number | null
): boolean {
  const isNarrow =
    inlineAvailableWidthPx !== null && inlineAvailableWidthPx < MIN_COMPACT_INLINE_TEXT_WIDTH_PX
  return (
    input.draft.includes('\n') ||
    input.draft.includes('\r') ||
    input.hasAttachments ||
    input.hasReplyQuote ||
    input.isDictating ||
    Boolean(input.hasGoalMode) ||
    Boolean(input.hasHeaderHint) ||
    Boolean(input.hasDraftNotSaved) ||
    isNarrow
  )
}

function canShrinkBackToCompact(
  input: NativeChatCompactComposerInput,
  inlineAvailableWidthPx: number | null
): boolean {
  if (input.isComposing) {
    return false
  }
  const { singleLineContentWidthPx } = input.measurements
  if (singleLineContentWidthPx === null || inlineAvailableWidthPx === null) {
    return false
  }
  return singleLineContentWidthPx <= inlineAvailableWidthPx - COMPACT_SHRINK_HYSTERESIS_PX
}

/** Resolves compact vs expanded layout with width-aware hysteresis so buttons moving below never oscillate. */
export function resolveNativeChatCompactComposerState(
  previous: NativeChatCompactComposerState,
  input: NativeChatCompactComposerInput
): NativeChatCompactComposerState {
  const scrollsInternally = isScrollingInternally(input.measurements)
  if (!input.settingEnabled || !input.isDockedChat) {
    return {
      mode: 'standard',
      wrapLatched: false,
      inlineAvailableWidthPx: null,
      scrollsInternally
    }
  }
  const inlineAvailableWidthPx = resolveInlineAvailableWidthPx(
    input.measurements,
    previous.inlineAvailableWidthPx
  )
  const isEmpty = input.draft.length === 0 && !input.isComposing
  const { contentHeightPx, singleLineMaxHeightPx, singleLineContentWidthPx } = input.measurements
  const wrappedByHeight =
    contentHeightPx !== null &&
    singleLineMaxHeightPx !== null &&
    contentHeightPx > singleLineMaxHeightPx
  const exceedsInlineWidth =
    !isEmpty &&
    singleLineContentWidthPx !== null &&
    inlineAvailableWidthPx !== null &&
    singleLineContentWidthPx > inlineAvailableWidthPx

  if (hasHardExpansionTrigger(input, inlineAvailableWidthPx)) {
    return {
      mode: 'expanded',
      wrapLatched: isEmpty ? false : previous.wrapLatched || wrappedByHeight || exceedsInlineWidth,
      inlineAvailableWidthPx,
      scrollsInternally
    }
  }
  if (isEmpty) {
    return {
      mode: 'compact',
      wrapLatched: false,
      inlineAvailableWidthPx,
      scrollsInternally: false
    }
  }
  if (wrappedByHeight || exceedsInlineWidth) {
    return {
      mode: 'expanded',
      wrapLatched: true,
      inlineAvailableWidthPx,
      scrollsInternally
    }
  }
  if (previous.wrapLatched || previous.mode === 'expanded') {
    if (canShrinkBackToCompact(input, inlineAvailableWidthPx)) {
      return {
        mode: 'compact',
        wrapLatched: false,
        inlineAvailableWidthPx,
        scrollsInternally
      }
    }
    return {
      mode: 'expanded',
      wrapLatched: true,
      inlineAvailableWidthPx,
      scrollsInternally
    }
  }
  return {
    mode: 'compact',
    wrapLatched: false,
    inlineAvailableWidthPx,
    scrollsInternally
  }
}
