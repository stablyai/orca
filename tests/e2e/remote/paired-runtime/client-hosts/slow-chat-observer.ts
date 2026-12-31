// Frame-level transcript observer and invariant analyzers for slow paired Home Chat E2E.
import type { Page } from '@stablyai/playwright-test'

declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- SAFETY: TypeScript global Window augmentation requires interface merging.
  interface Window {
    __slowChatObserverStop?: () => TranscriptFrame[]
    __slowChatObserverLatest?: () => TranscriptFrame | null
    __slowChatUploadPromise?: Promise<{ uploaded: number; failed: number; skipped: number }>
    __slowChatUploadSentBytes?: number
  }
}

export type TranscriptFrame = {
  ms: number
  reason: 'paint' | 'mutation' | 'selection'
  hasTranscript: boolean
  topGap: number
  middleGap: number
  bottomGap: number
  maxGapAnywhere: number
  columnTopGap: number
  scrollTop: number
  scrollHeight: number
  clientHeight: number
  foldCounts: number[]
  rowKeys: string[]
  quietToolRowPresent: boolean
  scheduledFailureKeys: string[]
  loadingLabels: string[]
  latestSpacingPx: number | null
  workerErrorVisible: boolean
  workerDockText: string[]
  selected: boolean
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

/** Deterministic PRNG for fixed-seed multi-timetable scenarios. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export async function startTranscriptObserver(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__slowChatObserverStop?.()

    const queryAll = <T extends Element>(root: ParentNode, selector: string): T[] =>
      Array.from(root.querySelectorAll<T>(selector))
    const isVisible = (el: Element): boolean => {
      if (
        el instanceof HTMLElement &&
        typeof el.checkVisibility === 'function' &&
        !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      ) {
        return false
      }
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0
    }
    const hasInkOrSkeleton = (el: Element): boolean => {
      const style = getComputedStyle(el)
      if (style.opacity === '0' || style.visibility === 'hidden') {
        return false
      }
      const text = el instanceof HTMLElement ? el.innerText.trim() : (el.textContent?.trim() ?? '')
      if (text.length > 0) {
        return true
      }
      const bg = style.backgroundColor
      const hasBg = bg !== '' && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent'
      const hasBorder =
        Number.parseFloat(style.borderTopWidth) > 0 ||
        Number.parseFloat(style.borderBottomWidth) > 0
      return hasBg || hasBorder
    }

    const frames: TranscriptFrame[] = []
    const start = performance.now()
    let stopped = false

    function sample(reason: 'paint' | 'mutation' | 'selection'): void {
      if (stopped) {
        return
      }
      const ms = Math.round(performance.now() - start)
      const scroller =
        queryAll<HTMLElement>(document, '[data-native-chat-scroll]').find(
          (el) => isVisible(el) && el.querySelector('[data-native-chat-transcript-column]')
        ) ?? null
      const column =
        scroller?.querySelector<HTMLElement>('[data-native-chat-transcript-column]') ?? null

      if (!scroller || !column) {
        frames.push({
          ms,
          reason,
          hasTranscript: false,
          topGap: 0,
          middleGap: 0,
          bottomGap: 0,
          maxGapAnywhere: 0,
          columnTopGap: 0,
          scrollTop: 0,
          scrollHeight: 0,
          clientHeight: 0,
          foldCounts: [],
          rowKeys: [],
          quietToolRowPresent: false,
          scheduledFailureKeys: [],
          loadingLabels: [],
          latestSpacingPx: null,
          workerErrorVisible: /workers couldn['’]t load/i.test(document.body.innerText),
          workerDockText: [],
          selected: !(getSelection()?.isCollapsed ?? true),
          needsYouPillShown: false,
          needsYouRowVisible: false
        })
      } else {
        const bounds = scroller.getBoundingClientRect()
        const clip = (r: DOMRect): [number, number] | null => {
          const top = Math.max(bounds.top, r.top)
          const bottom = Math.min(bounds.bottom, r.bottom)
          return bottom - top > 0.5 ? [top, bottom] : null
        }
        const onscreen = (el: Element): boolean =>
          isVisible(el) && clip(el.getBoundingClientRect()) !== null
        const rows = queryAll<HTMLElement>(column, '[data-native-chat-row-key]').filter(onscreen)
        const loadingEls = queryAll<HTMLElement>(
          document,
          '[data-native-chat-latest-loading], [data-native-chat-older-history]'
        ).filter(
          (el) => isVisible(el) && /Loading (latest|earlier|chat|messages)/i.test(el.innerText)
        )
        const latestEl = loadingEls.find((el) => el.hasAttribute('data-native-chat-latest-loading'))

        // Compute largest uncovered vertical interval anywhere in the reading area (top, middle, bottom).
        const placeholderEls = queryAll<HTMLElement>(
          scroller,
          '[data-native-chat-placeholder-line], [data-native-chat-skeleton-line], [data-native-chat-loading-placeholder], [data-slot="skeleton"], [class*="animate-pulse"]'
        ).filter((el) => isVisible(el) && hasInkOrSkeleton(el))
        const statusEls = queryAll<HTMLElement>(
          document,
          '[data-native-chat-latest-loading], [data-native-chat-older-history], [data-native-chat-activity-line]'
        ).filter((el) => isVisible(el) && (el.innerText?.trim().length ?? 0) > 0)

        const intervals: [number, number][] = []
        for (const el of [...rows, ...placeholderEls, ...statusEls]) {
          if (el.hasAttribute('data-native-chat-row-key') && !hasInkOrSkeleton(el)) {
            continue
          }
          const clipped = clip(el.getBoundingClientRect())
          if (clipped) {
            intervals.push(clipped)
          }
        }
        intervals.sort((a, b) => a[0] - b[0])
        const merged: [number, number][] = []
        for (const interval of intervals) {
          const prev = merged.at(-1)
          if (!prev || interval[0] > prev[1]) {
            merged.push([interval[0], interval[1]])
          } else if (interval[1] > prev[1]) {
            prev[1] = interval[1]
          }
        }

        let topGap = Math.round(bounds.height)
        let middleGap = 0
        let bottomGap = Math.round(bounds.height)
        if (merged.length > 0) {
          topGap = Math.max(0, Math.round(merged[0]![0] - bounds.top))
          bottomGap = Math.max(0, Math.round(bounds.bottom - merged.at(-1)![1]))
          for (let i = 1; i < merged.length; i += 1) {
            middleGap = Math.max(middleGap, Math.round(merged[i]![0] - merged[i - 1]![1]))
          }
        }
        const maxGapAnywhere = Math.max(topGap, middleGap, bottomGap)
        const colRect = column.getBoundingClientRect()
        const foldCounts = queryAll<HTMLElement>(column, '[data-native-chat-bot-fold-count]')
          .filter(onscreen)
          .map((el) => Number.parseInt(el.innerText, 10))
          .filter((n) => Number.isFinite(n))
        const rowKeys = rows.map((el) => el.dataset.nativeChatRowKey ?? '')
        const scheduledFailureKeys = rows
          .filter(
            (el) => /Scheduled/i.test(el.innerText) && /couldn['’]t finish/i.test(el.innerText)
          )
          .map((el) => el.dataset.nativeChatRowKey ?? '')
        // The outer [data-native-chat-background-tasks] float wrapper has h-0; inspect visible child controls.
        const dockEls = queryAll<HTMLElement>(
          document,
          '[data-native-chat-background-tasks]'
        ).filter(
          (el) =>
            el.innerText.trim().length > 0 &&
            queryAll<HTMLElement>(el, 'button').some((btn) => isVisible(btn))
        )
        const pillEl = document.querySelector<HTMLElement>(
          '[data-native-chat-needs-you-island][data-shown="true"]'
        )
        const quietToolRowPresent = rows.some(
          (el) =>
            (el.dataset.nativeChatRowKey ?? '').includes('read-catalog') ||
            /Worked for|catalog\.md|Read/i.test(el.innerText)
        )

        const textLoadingSigns = loadingEls.map((el) => el.innerText.trim())
        // A pulsing skeleton block without text is a valid single loading sign (Wave 1A underfilled mode).
        const loadingLabels =
          placeholderEls.length > 0 &&
          !placeholderEls.some((el) => el.closest('[data-native-chat-latest-loading]'))
            ? [...textLoadingSigns, 'loading-skeleton']
            : textLoadingSigns

        frames.push({
          ms,
          reason,
          hasTranscript: true,
          topGap,
          middleGap,
          bottomGap,
          maxGapAnywhere,
          columnTopGap: Math.round(colRect.top - bounds.top),
          scrollTop: Math.round(scroller.scrollTop),
          scrollHeight: scroller.scrollHeight,
          clientHeight: scroller.clientHeight,
          foldCounts,
          rowKeys,
          quietToolRowPresent,
          scheduledFailureKeys,
          loadingLabels,
          latestSpacingPx: latestEl
            ? Math.round(latestEl.getBoundingClientRect().top - colRect.bottom)
            : null,
          workerErrorVisible: /workers couldn['’]t load/i.test(document.body.innerText),
          workerDockText: dockEls.map((el) => el.innerText.trim()),
          selected: !(getSelection()?.isCollapsed ?? true),
          needsYouPillShown: Boolean(pillEl && isVisible(pillEl)),
          needsYouRowVisible: /Needs you|Which collection/i.test(column.innerText)
        })
      }

      if (reason === 'paint') {
        requestAnimationFrame(() => sample('paint'))
      }
    }

    const onSelection = (): void => sample('selection')
    const observer = new MutationObserver(() => sample('mutation'))
    document.addEventListener('selectionchange', onSelection)
    observer.observe(document.body, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true
    })
    requestAnimationFrame(() => sample('paint'))

    window.__slowChatObserverLatest = () => frames.at(-1) ?? null
    window.__slowChatObserverStop = () => {
      stopped = true
      observer.disconnect()
      document.removeEventListener('selectionchange', onSelection)
      return frames
    }
  })
}

export async function stopTranscriptObserver(page: Page): Promise<TranscriptFrame[]> {
  return page.evaluate(() => window.__slowChatObserverStop?.() ?? [])
}

/** Advances until at least `durationMs` of real renderer frames have been sampled. */
export async function observeRendererWindow(page: Page, durationMs: number): Promise<void> {
  await page.evaluate(
    (ms) =>
      new Promise<void>((resolve) => {
        const deadline = performance.now() + ms
        const step = (): void => {
          if (performance.now() >= deadline) {
            resolve()
            return
          }
          requestAnimationFrame(step)
        }
        requestAnimationFrame(step)
      }),
    durationMs
  )
}

export function analyzeLoadingSign(
  frames: readonly TranscriptFrame[],
  windowEndMs?: number
): LoadingSignSummary {
  const scoped = frames.filter(
    (frame) => frame.hasTranscript && (windowEndMs === undefined || frame.ms <= windowEndMs)
  )
  let maxSimultaneousLabels = 0
  let minSpacingPx: number | null = null
  const episodes: LoadingEpisode[] = []
  let active: LoadingEpisode | null = null

  for (const frame of scoped) {
    if (frame.loadingLabels.length > maxSimultaneousLabels) {
      maxSimultaneousLabels = frame.loadingLabels.length
    }
    if (frame.latestSpacingPx !== null) {
      minSpacingPx =
        minSpacingPx === null
          ? frame.latestSpacingPx
          : Math.min(minSpacingPx, frame.latestSpacingPx)
    }
    const isOn = frame.loadingLabels.length > 0
    if (isOn && !active) {
      active = {
        startMs: frame.ms,
        endMs: null,
        dwellMs: null,
        labels: [...frame.loadingLabels]
      }
      episodes.push(active)
    } else if (!isOn && active) {
      active.endMs = frame.ms
      active.dwellMs = frame.ms - active.startMs
      active = null
    }
  }

  const completedDwellMs = episodes
    .map((episode) => episode.dwellMs)
    .filter((dwell): dwell is number => dwell !== null)

  return {
    maxSimultaneousLabels,
    minSpacingPx,
    completedDwellMs,
    minCompletedDwellMs: completedDwellMs.length > 0 ? Math.min(...completedDwellMs) : null,
    episodes,
    flashCount: Math.max(0, episodes.length - 1)
  }
}
