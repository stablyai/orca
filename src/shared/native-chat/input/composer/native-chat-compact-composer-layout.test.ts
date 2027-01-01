import { describe, expect, it } from 'vitest'
import {
  COMPACT_SHRINK_HYSTERESIS_PX,
  computeSingleLineMaxHeightPx,
  DEFAULT_INLINE_CHROME_WIDTH_PX,
  INITIAL_COMPACT_COMPOSER_STATE,
  MIN_COMPACT_INLINE_TEXT_WIDTH_PX,
  readScopedInlineChromeWidth,
  resolveEditorContentHeightPx,
  resolveNativeChatCompactComposerState,
  writeScopedInlineChromeWidth,
  type NativeChatCompactComposerInput,
  type NativeChatCompactComposerMeasurements,
  type ScopedInlineChromeWidth
} from './native-chat-compact-composer-layout'

function makeMeasurements(
  overrides: Partial<NativeChatCompactComposerMeasurements> = {}
): NativeChatCompactComposerMeasurements {
  return {
    containerWidthPx: 600,
    inlineChromeWidthPx: 170,
    contentHeightPx: 32,
    singleLineMaxHeightPx: 40,
    singleLineContentWidthPx: 0,
    maxHeightPx: 168,
    ...overrides
  }
}

function makeInput(
  overrides: Partial<NativeChatCompactComposerInput> = {}
): NativeChatCompactComposerInput {
  return {
    settingEnabled: true,
    isDockedChat: true,
    draft: '',
    isComposing: false,
    hasAttachments: false,
    hasReplyQuote: false,
    isDictating: false,
    hasGoalMode: false,
    hasHeaderHint: false,
    hasDraftNotSaved: false,
    measurements: makeMeasurements(),
    ...overrides
  }
}

describe('nativeChatCompactComposerLayout', () => {
  it('stays in standard multi-line layout when setting is disabled or composer is not docked', () => {
    const disabled = resolveNativeChatCompactComposerState(
      INITIAL_COMPACT_COMPOSER_STATE,
      makeInput({ settingEnabled: false, draft: 'hi' })
    )
    expect(disabled).toEqual({
      mode: 'standard',
      wrapLatched: false,
      inlineAvailableWidthPx: null,
      scrollsInternally: false
    })

    const launchPrompt = resolveNativeChatCompactComposerState(
      INITIAL_COMPACT_COMPOSER_STATE,
      makeInput({ settingEnabled: true, isDockedChat: false, draft: '' })
    )
    expect(launchPrompt).toEqual({
      mode: 'standard',
      wrapLatched: false,
      inlineAvailableWidthPx: null,
      scrollsInternally: false
    })
  })

  it('uses compact single-line mode when enabled for empty or short single-line text', () => {
    const empty = resolveNativeChatCompactComposerState(
      INITIAL_COMPACT_COMPOSER_STATE,
      makeInput({ draft: '', measurements: makeMeasurements({ singleLineContentWidthPx: 0 }) })
    )
    expect(empty.mode).toBe('compact')
    expect(empty.wrapLatched).toBe(false)
    expect(empty.inlineAvailableWidthPx).toBe(430)

    const short = resolveNativeChatCompactComposerState(
      empty,
      makeInput({
        draft: 'Hello world',
        measurements: makeMeasurements({
          contentHeightPx: 32,
          singleLineMaxHeightPx: 40,
          singleLineContentWidthPx: 84
        })
      })
    )
    expect(short.mode).toBe('compact')
    expect(short.wrapLatched).toBe(false)
  })

  it('expands immediately on explicit newline and shrinks cleanly when newline is deleted on short text', () => {
    const compact = resolveNativeChatCompactComposerState(
      INITIAL_COMPACT_COMPOSER_STATE,
      makeInput({
        draft: 'hello',
        measurements: makeMeasurements({ singleLineContentWidthPx: 40 })
      })
    )
    expect(compact.mode).toBe('compact')

    const withLf = resolveNativeChatCompactComposerState(
      compact,
      makeInput({
        draft: 'hello\nworld',
        measurements: makeMeasurements({ contentHeightPx: 52, singleLineContentWidthPx: null })
      })
    )
    expect(withLf.mode).toBe('expanded')

    const withCr = resolveNativeChatCompactComposerState(
      compact,
      makeInput({
        draft: 'hello\rworld',
        measurements: makeMeasurements({ contentHeightPx: 32, singleLineContentWidthPx: null })
      })
    )
    expect(withCr.mode).toBe('expanded')

    const joinedShort = resolveNativeChatCompactComposerState(
      withLf,
      makeInput({
        draft: 'helloworld',
        measurements: makeMeasurements({ contentHeightPx: 32, singleLineContentWidthPx: 75 })
      })
    )
    expect(joinedShort.mode).toBe('compact')
    expect(joinedShort.wrapLatched).toBe(false)

    const joinedLong = resolveNativeChatCompactComposerState(
      withLf,
      makeInput({
        draft: 'a very long line that still exceeds the inline available width',
        measurements: makeMeasurements({ contentHeightPx: 32, singleLineContentWidthPx: 435 })
      })
    )
    expect(joinedLong.mode).toBe('expanded')
    expect(joinedLong.wrapLatched).toBe(true)
  })

  it('prevents layout oscillation when buttons move below and widen the editor across the wrap boundary', () => {
    // Inline width = 600 - 170 = 430px; shrink threshold = 430 - COMPACT_SHRINK_HYSTERESIS_PX (406px).
    const compact = resolveNativeChatCompactComposerState(
      INITIAL_COMPACT_COMPOSER_STATE,
      makeInput({
        draft: 'Almost wrapping text',
        measurements: makeMeasurements({
          containerWidthPx: 600,
          inlineChromeWidthPx: 170,
          contentHeightPx: 32,
          singleLineMaxHeightPx: 40,
          singleLineContentWidthPx: 422
        })
      })
    )
    expect(compact.mode).toBe('compact')

    // User types a few more chars: in compact mode (430px wide) the 438px text wraps to 2 lines (52px).
    const wrapped = resolveNativeChatCompactComposerState(
      compact,
      makeInput({
        draft: 'Almost wrapping text plus more',
        measurements: makeMeasurements({
          containerWidthPx: 600,
          inlineChromeWidthPx: 170,
          contentHeightPx: 52,
          singleLineMaxHeightPx: 40,
          singleLineContentWidthPx: null
        })
      })
    )
    expect(wrapped.mode).toBe('expanded')
    expect(wrapped.wrapLatched).toBe(true)

    // After switching to expanded, buttons sit below and editor widens to 600px,
    // so the 438px text now renders on 1 visual line (32px). It MUST stay expanded (no flip-flop!).
    let current = wrapped
    for (let step = 0; step < 6; step += 1) {
      current = resolveNativeChatCompactComposerState(
        current,
        makeInput({
          draft: 'Almost wrapping text plus more',
          measurements: makeMeasurements({
            containerWidthPx: 600,
            inlineChromeWidthPx: 170,
            contentHeightPx: 32,
            singleLineMaxHeightPx: 40,
            singleLineContentWidthPx: 438
          })
        })
      )
      expect(current.mode).toBe('expanded')
      expect(current.wrapLatched).toBe(true)
    }

    // Backspacing into the hysteresis deadband (between 406px and 430px) MUST stay expanded.
    const inDeadband = resolveNativeChatCompactComposerState(
      current,
      makeInput({
        draft: 'Almost wrapping text plu',
        measurements: makeMeasurements({
          containerWidthPx: 600,
          inlineChromeWidthPx: 170,
          contentHeightPx: 32,
          singleLineMaxHeightPx: 40,
          singleLineContentWidthPx: 430 - COMPACT_SHRINK_HYSTERESIS_PX + 1
        })
      })
    )
    expect(inDeadband.mode).toBe('expanded')
    expect(inDeadband.wrapLatched).toBe(true)

    // Deleting clearly below the hysteresis threshold shrinks cleanly back to compact and stays stable.
    const shrunk = resolveNativeChatCompactComposerState(
      inDeadband,
      makeInput({
        draft: 'Short again',
        measurements: makeMeasurements({
          containerWidthPx: 600,
          inlineChromeWidthPx: 170,
          contentHeightPx: 32,
          singleLineMaxHeightPx: 40,
          singleLineContentWidthPx: 430 - COMPACT_SHRINK_HYSTERESIS_PX
        })
      })
    )
    expect(shrunk.mode).toBe('compact')
    expect(shrunk.wrapLatched).toBe(false)

    const stableAfterShrink = resolveNativeChatCompactComposerState(
      shrunk,
      makeInput({
        draft: 'Short again',
        measurements: makeMeasurements({
          containerWidthPx: 600,
          inlineChromeWidthPx: 170,
          contentHeightPx: 32,
          singleLineMaxHeightPx: 40,
          singleLineContentWidthPx: 430 - COMPACT_SHRINK_HYSTERESIS_PX
        })
      })
    )
    expect(stableAfterShrink.mode).toBe('compact')
    expect(stableAfterShrink.wrapLatched).toBe(false)
  })

  it('stays latched expanded without single-line width measurement until draft is cleared or sent', () => {
    const wrapped = resolveNativeChatCompactComposerState(
      INITIAL_COMPACT_COMPOSER_STATE,
      makeInput({
        draft: 'Wrapped text',
        measurements: makeMeasurements({
          contentHeightPx: 52,
          singleLineMaxHeightPx: 40,
          singleLineContentWidthPx: null
        })
      })
    )
    expect(wrapped.mode).toBe('expanded')
    expect(wrapped.wrapLatched).toBe(true)

    const unmeasuredOneLine = resolveNativeChatCompactComposerState(
      wrapped,
      makeInput({
        draft: 'Wrapped text',
        measurements: makeMeasurements({
          contentHeightPx: 32,
          singleLineMaxHeightPx: 40,
          singleLineContentWidthPx: null
        })
      })
    )
    expect(unmeasuredOneLine.mode).toBe('expanded')
    expect(unmeasuredOneLine.wrapLatched).toBe(true)

    const cleared = resolveNativeChatCompactComposerState(
      unmeasuredOneLine,
      makeInput({
        draft: '',
        measurements: makeMeasurements({
          contentHeightPx: 32,
          singleLineMaxHeightPx: 40,
          singleLineContentWidthPx: 0
        })
      })
    )
    expect(cleared.mode).toBe('compact')
    expect(cleared.wrapLatched).toBe(false)
  })

  it('never shrinks prematurely during active IME composition with provisional DOM text', () => {
    const composingWrapped = resolveNativeChatCompactComposerState(
      INITIAL_COMPACT_COMPOSER_STATE,
      makeInput({
        draft: '',
        isComposing: true,
        measurements: makeMeasurements({
          contentHeightPx: 52,
          singleLineMaxHeightPx: 40,
          singleLineContentWidthPx: null
        })
      })
    )
    expect(composingWrapped.mode).toBe('expanded')
    expect(composingWrapped.wrapLatched).toBe(true)

    // Even when expanded width lets provisional text sit on one line, do not shrink mid-composition.
    const stillComposing = resolveNativeChatCompactComposerState(
      composingWrapped,
      makeInput({
        draft: '',
        isComposing: true,
        measurements: makeMeasurements({
          contentHeightPx: 32,
          singleLineMaxHeightPx: 40,
          singleLineContentWidthPx: 200
        })
      })
    )
    expect(stillComposing.mode).toBe('expanded')
    expect(stillComposing.wrapLatched).toBe(true)

    const compositionCleared = resolveNativeChatCompactComposerState(
      stillComposing,
      makeInput({
        draft: '',
        isComposing: false,
        measurements: makeMeasurements({
          contentHeightPx: 32,
          singleLineMaxHeightPx: 40,
          singleLineContentWidthPx: 0
        })
      })
    )
    expect(compositionCleared.mode).toBe('compact')
    expect(compositionCleared.wrapLatched).toBe(false)
  })

  it('expands cleanly for attachments, quotes, voice recording, goal mode, header hints, unsaved warnings, and narrow containers', () => {
    const cases: readonly Partial<NativeChatCompactComposerInput>[] = [
      { hasAttachments: true },
      { hasReplyQuote: true },
      { isDictating: true },
      { hasGoalMode: true },
      { hasHeaderHint: true },
      { hasDraftNotSaved: true },
      {
        measurements: makeMeasurements({
          containerWidthPx: DEFAULT_INLINE_CHROME_WIDTH_PX + MIN_COMPACT_INLINE_TEXT_WIDTH_PX - 1,
          inlineChromeWidthPx: null
        })
      }
    ]
    for (const override of cases) {
      const expanded = resolveNativeChatCompactComposerState(
        INITIAL_COMPACT_COMPOSER_STATE,
        makeInput(override)
      )
      expect(expanded.mode).toBe('expanded')

      // Removing the trigger on an empty draft restores compact mode cleanly.
      const restored = resolveNativeChatCompactComposerState(expanded, makeInput())
      expect(restored.mode).toBe('compact')
      expect(restored.wrapLatched).toBe(false)
    }
  })

  it('tracks max-height internal scrolling and scales single-line height threshold with typography', () => {
    expect(computeSingleLineMaxHeightPx(20, 12)).toBe(40)
    expect(computeSingleLineMaxHeightPx(28, 12)).toBe(51.2)
    expect(computeSingleLineMaxHeightPx(0, 12)).toBe(40)

    const scrolling = resolveNativeChatCompactComposerState(
      INITIAL_COMPACT_COMPOSER_STATE,
      makeInput({
        draft: 'line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8\nline 9',
        measurements: makeMeasurements({
          contentHeightPx: 220,
          singleLineMaxHeightPx: 40,
          singleLineContentWidthPx: null,
          maxHeightPx: 168
        })
      })
    )
    expect(scrolling.mode).toBe('expanded')
    expect(scrolling.scrollsInternally).toBe(true)

    const belowCap = resolveNativeChatCompactComposerState(
      scrolling,
      makeInput({
        draft: 'line 1\nline 2',
        measurements: makeMeasurements({
          contentHeightPx: 52,
          singleLineMaxHeightPx: 40,
          singleLineContentWidthPx: null,
          maxHeightPx: 168
        })
      })
    )
    expect(belowCap.mode).toBe('expanded')
    expect(belowCap.scrollsInternally).toBe(false)
  })

  it('excludes CSS min-height from wrap detection on coarse pointers and small terminal fonts', () => {
    // Coarse pointer: pointer-coarse:min-h-11 (44px) with default 20px line height + 12px padding -> single line limit 40px.
    const coarseSingleLineHeight = resolveEditorContentHeightPx({
      childrenSpanHeightPx: 20,
      verticalPaddingPx: 12,
      offsetHeightPx: 44,
      scrollHeightPx: 44,
      minHeightPx: 44
    })
    expect(coarseSingleLineHeight).toBe(32)

    const coarseCompact = resolveNativeChatCompactComposerState(
      INITIAL_COMPACT_COMPOSER_STATE,
      makeInput({
        draft: 'a',
        measurements: makeMeasurements({
          contentHeightPx: coarseSingleLineHeight,
          scrollHeightPx: 44,
          singleLineMaxHeightPx: computeSingleLineMaxHeightPx(20, 12),
          singleLineContentWidthPx: 24
        })
      })
    )
    expect(coarseCompact.mode).toBe('compact')
    expect(coarseCompact.wrapLatched).toBe(false)

    // Wrapping onto 2 lines inside the 44px coarse box (children span 40px + 12px padding = 52px > 40px) still expands.
    const coarseWrappedHeight = resolveEditorContentHeightPx({
      childrenSpanHeightPx: 40,
      verticalPaddingPx: 12,
      offsetHeightPx: 52,
      scrollHeightPx: 52,
      minHeightPx: 44
    })
    expect(coarseWrappedHeight).toBe(52)

    const coarseExpanded = resolveNativeChatCompactComposerState(
      coarseCompact,
      makeInput({
        draft: 'Wrapped text across two lines on a touch device',
        measurements: makeMeasurements({
          contentHeightPx: coarseWrappedHeight,
          scrollHeightPx: 52,
          singleLineMaxHeightPx: computeSingleLineMaxHeightPx(20, 12),
          singleLineContentWidthPx: null
        })
      })
    )
    expect(coarseExpanded.mode).toBe('expanded')
    expect(coarseExpanded.wrapLatched).toBe(true)

    // Small terminal font (10px -> 15px line height) in min-h-8 (32px) expanded box (paddingY 8px -> single-line limit 29px).
    const smallFontLimit = computeSingleLineMaxHeightPx(15, 8)
    expect(smallFontLimit).toBe(29)

    const smallFontSingleLineHeight = resolveEditorContentHeightPx({
      childrenSpanHeightPx: 15,
      verticalPaddingPx: 8,
      offsetHeightPx: 32,
      scrollHeightPx: 32,
      minHeightPx: 32
    })
    expect(smallFontSingleLineHeight).toBe(23)

    const smallFontShrunk = resolveNativeChatCompactComposerState(
      {
        mode: 'expanded',
        wrapLatched: true,
        inlineAvailableWidthPx: 430,
        scrollsInternally: false
      },
      makeInput({
        draft: 'short',
        measurements: makeMeasurements({
          contentHeightPx: smallFontSingleLineHeight,
          scrollHeightPx: 32,
          singleLineMaxHeightPx: smallFontLimit,
          singleLineContentWidthPx: 48
        })
      })
    )
    expect(smallFontShrunk.mode).toBe('compact')
    expect(smallFontShrunk.wrapLatched).toBe(false)

    // Two wrapped lines at 10px font (children span 30px + 8px padding = 38px > 29px) expand cleanly.
    const smallFontTwoLinesHeight = resolveEditorContentHeightPx({
      childrenSpanHeightPx: 30,
      verticalPaddingPx: 8,
      offsetHeightPx: 38,
      scrollHeightPx: 38,
      minHeightPx: 32
    })
    expect(smallFontTwoLinesHeight).toBe(38)

    const smallFontWrapped = resolveNativeChatCompactComposerState(
      smallFontShrunk,
      makeInput({
        draft: 'Long small font text that wraps onto two visual lines',
        measurements: makeMeasurements({
          contentHeightPx: smallFontTwoLinesHeight,
          scrollHeightPx: 38,
          singleLineMaxHeightPx: smallFontLimit,
          singleLineContentWidthPx: null
        })
      })
    )
    expect(smallFontWrapped.mode).toBe('expanded')
    expect(smallFontWrapped.wrapLatched).toBe(true)

    // Fallback without measurable children: box at min-height does not false-wrap, overflow past min-height still wraps, and scrollHeight still drives maxHeight scroll detection.
    expect(
      resolveEditorContentHeightPx({
        childrenSpanHeightPx: null,
        verticalPaddingPx: 12,
        offsetHeightPx: 44,
        scrollHeightPx: 44,
        minHeightPx: 44
      })
    ).toBeNull()
    expect(
      resolveEditorContentHeightPx({
        childrenSpanHeightPx: null,
        verticalPaddingPx: 12,
        offsetHeightPx: 44,
        scrollHeightPx: 56,
        minHeightPx: 44
      })
    ).toBe(56)

    const scrollViaScrollHeight = resolveNativeChatCompactComposerState(
      INITIAL_COMPACT_COMPOSER_STATE,
      makeInput({
        draft: 'line 1\nline 2\nline 3\nline 4\nline 5',
        measurements: makeMeasurements({
          contentHeightPx: 120,
          scrollHeightPx: 210,
          maxHeightPx: 168
        })
      })
    )
    expect(scrollViaScrollHeight.scrollsInternally).toBe(true)
  })

  it('scopes cached inline chrome width per draftScopeKey so switching chats never inherits stale chrome width', () => {
    // Chat A measured wide inline chrome (210px). At a 340px container width, 340 - 210 = 130 < 160 -> expanded.
    let cached: ScopedInlineChromeWidth | null = null
    cached = writeScopedInlineChromeWidth(cached, 'chat-a', 210)
    expect(readScopedInlineChromeWidth(cached, 'chat-a')).toBe(210)

    const chatAAt340 = resolveNativeChatCompactComposerState(
      INITIAL_COMPACT_COMPOSER_STATE,
      makeInput({
        draft: '',
        measurements: makeMeasurements({
          containerWidthPx: 340,
          inlineChromeWidthPx: readScopedInlineChromeWidth(cached, 'chat-a')
        })
      })
    )
    expect(chatAAt340.mode).toBe('expanded')

    // Switching to chat B must ignore chat A's cached width and fall back to null (DEFAULT_INLINE_CHROME_WIDTH_PX = 160),
    // leaving 340 - 160 = 180 >= 160 so an empty draft in chat B stays compact instead of getting stuck expanded.
    expect(readScopedInlineChromeWidth(cached, 'chat-b')).toBeNull()
    expect(writeScopedInlineChromeWidth(cached, 'chat-b', null)).toBeNull()

    const chatBAt340 = resolveNativeChatCompactComposerState(
      INITIAL_COMPACT_COMPOSER_STATE,
      makeInput({
        draft: '',
        measurements: makeMeasurements({
          containerWidthPx: 340,
          inlineChromeWidthPx: readScopedInlineChromeWidth(cached, 'chat-b')
        })
      })
    )
    expect(chatBAt340.mode).toBe('compact')
    expect(chatBAt340.inlineAvailableWidthPx).toBe(340 - DEFAULT_INLINE_CHROME_WIDTH_PX)

    // Re-measuring chat B updates the cache scoped to chat B, and preserves it across compact -> expanded -> compact.
    cached = writeScopedInlineChromeWidth(cached, 'chat-b', 110)
    expect(cached).toEqual({ scopeKey: 'chat-b', widthPx: 110 })
    expect(readScopedInlineChromeWidth(cached, 'chat-b')).toBe(110)

    // Entering expanded mode on chat B (no new inline measurement) keeps chat B's cached 110px for hysteresis.
    cached = writeScopedInlineChromeWidth(cached, 'chat-b', null)
    expect(readScopedInlineChromeWidth(cached, 'chat-b')).toBe(110)

    const chatBExpanded = resolveNativeChatCompactComposerState(
      chatBAt340,
      makeInput({
        draft: 'Wrapped line in chat B',
        measurements: makeMeasurements({
          containerWidthPx: 340,
          inlineChromeWidthPx: readScopedInlineChromeWidth(cached, 'chat-b'),
          contentHeightPx: 52,
          singleLineMaxHeightPx: 40,
          singleLineContentWidthPx: null
        })
      })
    )
    expect(chatBExpanded.mode).toBe('expanded')
    expect(chatBExpanded.inlineAvailableWidthPx).toBe(230)

    // Still in chat B: text of 215px exceeds 230 - 24 (206px), so it stays expanded without oscillating.
    const chatBInDeadband = resolveNativeChatCompactComposerState(
      chatBExpanded,
      makeInput({
        draft: 'Wrapped line in chat B',
        measurements: makeMeasurements({
          containerWidthPx: 340,
          inlineChromeWidthPx: readScopedInlineChromeWidth(cached, 'chat-b'),
          contentHeightPx: 32,
          singleLineMaxHeightPx: 40,
          singleLineContentWidthPx: 215
        })
      })
    )
    expect(chatBInDeadband.mode).toBe('expanded')

    // Deleting below 230 - 24 = 206px shrinks chat B cleanly back to compact.
    const chatBShrunk = resolveNativeChatCompactComposerState(
      chatBInDeadband,
      makeInput({
        draft: 'Short',
        measurements: makeMeasurements({
          containerWidthPx: 340,
          inlineChromeWidthPx: readScopedInlineChromeWidth(cached, 'chat-b'),
          contentHeightPx: 32,
          singleLineMaxHeightPx: 40,
          singleLineContentWidthPx: 180
        })
      })
    )
    expect(chatBShrunk.mode).toBe('compact')
  })
})
