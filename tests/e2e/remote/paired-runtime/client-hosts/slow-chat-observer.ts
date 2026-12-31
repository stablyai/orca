// High-frequency renderer DOM observer for slow paired Home Chat Electron E2E.
import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import type { TranscriptFrame, VisibleFold } from './slow-chat-evaluator'

export * from './slow-chat-evaluator'

declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- SAFETY: TypeScript global Window augmentation requires interface merging.
  interface Window {
    __slowChatObserverStop?: () => TranscriptFrame[]
    __slowChatObserverLatest?: () => TranscriptFrame | null
    __slowChatUploadPromise?: Promise<{ uploaded: number; failed: number; skipped: number }>
  }
}

export async function enableUnthrottledRendererSampling(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.setBackgroundThrottling(true)
        win.webContents.setBackgroundThrottling(false)
      }
    }
  })
}

export async function clickSidebarBot(page: Page, name: string): Promise<void> {
  const ok = await page.evaluate((botName) => {
    const direct = Array.from(
      document.querySelectorAll<HTMLElement>('button, [role="button"]')
    ).find((el) => el.innerText.trim() === botName && el.getBoundingClientRect().left < 320)
    if (direct) {
      direct.click()
      return true
    }
    const label = Array.from(document.querySelectorAll<HTMLElement>('*')).find(
      (el) =>
        el.children.length === 0 &&
        el.textContent?.trim() === botName &&
        el.getBoundingClientRect().left < 320 &&
        el.getBoundingClientRect().width > 0
    )
    const group = label?.parentElement?.parentElement?.parentElement
    const homeBtn =
      group &&
      Array.from(group.querySelectorAll<HTMLElement>('button')).find((b) =>
        /Home Chat/i.test(b.textContent ?? '')
      )
    const target = homeBtn ?? label?.parentElement?.parentElement ?? null
    if (!target) {
      return false
    }
    target.click()
    return true
  }, name)
  if (!ok) {
    throw new Error(`Sidebar button for bot "${name}" was not found`)
  }
}

export async function startTranscriptObserver(
  page: Page,
  options?: { clickSidebarBot?: string }
): Promise<void> {
  if (options?.clickSidebarBot) {
    await clickSidebarBot(page, options.clickSidebarBot)
  }
  await page.evaluate((afterClick) => {
    window.__slowChatObserverStop?.()
    const readText = (el: Element): string => (el.textContent ?? '').trim()
    const hiddenStyle = (el: Element): boolean =>
      el instanceof HTMLElement && (el.style.visibility === 'hidden' || el.style.opacity === '0')
    const isRowConcealed = (el: Element): boolean => {
      const c = el.closest('[data-native-chat-row-key], [data-native-chat-transcript-column]') ?? el
      return (
        Boolean(c.closest('[inert], [aria-hidden="true"], [data-native-chat-concealed="true"]')) ||
        hiddenStyle(c)
      )
    }
    const isVisible = (el: Element): boolean => {
      if (el.closest('[inert], [data-native-chat-concealed="true"]') || hiddenStyle(el)) {
        return false
      }
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0
    }
    const hasInk = (el: Element): boolean => {
      if (readText(el).length > 0) {
        return true
      }
      const s = getComputedStyle(el)
      return (
        s.visibility !== 'hidden' &&
        Number.parseFloat(s.opacity) >= 0.05 &&
        (Boolean(
          s.backgroundColor && !/^(transparent|rgba\(0,\s*0,\s*0,\s*0\))$/.test(s.backgroundColor)
        ) ||
          Number.parseFloat(s.borderTopWidth) > 0 ||
          Number.parseFloat(s.borderBottomWidth) > 0)
      )
    }

    const frames: TranscriptFrame[] = []
    let start = performance.now()
    let stopped = false
    let lastSampleAt = -100

    function sample(reason: 'paint' | 'timer' | 'mutation' | 'selection'): void {
      if (stopped) {
        return
      }
      const ms = Math.round(performance.now() - start)
      let workerErrorVisible = false
      const workerDockText: string[] = []
      for (const el of document.querySelectorAll<HTMLElement>(
        '[data-native-chat-background-tasks]'
      )) {
        const text = readText(el)
        if (!text) {
          continue
        }
        const hasBtn = Array.from(el.querySelectorAll<HTMLElement>('button')).some(isVisible)
        if (!hasBtn && !isVisible(el)) {
          continue
        }
        if (/workers couldn['’]t load/i.test(text)) {
          workerErrorVisible = true
        }
        if (hasBtn) {
          workerDockText.push(text)
        }
      }

      const scroller = Array.from(
        document.querySelectorAll<HTMLElement>('[data-native-chat-scroll]')
      ).find((el) => isVisible(el) && el.querySelector('[data-native-chat-transcript-column]'))
      const column = scroller?.querySelector<HTMLElement>('[data-native-chat-transcript-column]')
      if (!scroller || !column) {
        const pane = document.querySelector<HTMLElement>(
          '[data-native-chat-scroll], [data-native-chat-pane], main'
        )
        const ph = pane ? Math.round(pane.getBoundingClientRect().height) : 0
        const h = ph > 0 ? ph : Math.max(1, Math.round(window.innerHeight))
        frames.push({
          ms,
          reason,
          hasTranscript: false,
          topGap: h,
          middleGap: 0,
          bottomGap: h,
          maxGapAnywhere: h,
          scrollTop: 0,
          foldCounts: [],
          folds: [],
          rowKeys: [],
          rowTops: {},
          scheduledFailureKeys: [],
          skeletonVisible: false,
          loadingLabels: [],
          latestSpacingPx: null,
          workerErrorVisible,
          workerDockText,
          needsYouPillShown: false,
          needsYouRowVisible: false
        })
        return
      }

      const bounds = scroller.getBoundingClientRect()
      const clip = (r: DOMRect): [number, number] | null => {
        const top = Math.max(bounds.top, r.top)
        const bottom = Math.min(bounds.bottom, r.bottom)
        return bottom - top > 0.5 ? [top, bottom] : null
      }
      const rowsWithRect: { el: HTMLElement; rect: DOMRect; clipped: [number, number] }[] = []
      for (const el of column.querySelectorAll<HTMLElement>('[data-native-chat-row-key]')) {
        if (isRowConcealed(el)) {
          continue
        }
        const rect = el.getBoundingClientRect()
        const clipped = rect.width > 0 && rect.height > 0 ? clip(rect) : null
        if (clipped) {
          rowsWithRect.push({ el, rect, clipped })
        }
      }
      const loadingEls = Array.from(
        document.querySelectorAll<HTMLElement>(
          '[data-native-chat-latest-loading], [data-native-chat-older-history]'
        )
      ).filter(
        (el) => isVisible(el) && /Loading (latest|earlier|chat|messages)/i.test(readText(el))
      )
      const latestEl = loadingEls.find((el) => el.hasAttribute('data-native-chat-latest-loading'))
      const placeholderEls = Array.from(
        scroller.querySelectorAll<HTMLElement>(
          '[data-native-chat-placeholder-line], [data-native-chat-skeleton-line], [data-native-chat-loading-placeholder], [data-slot="skeleton"], .animate-pulse'
        )
      ).filter((el) => isVisible(el) && hasInk(el))
      const statusEls = Array.from(
        document.querySelectorAll<HTMLElement>(
          '[data-native-chat-latest-loading], [data-native-chat-older-history], [data-native-chat-activity-line]'
        )
      ).filter((el) => isVisible(el) && readText(el).length > 0)

      const intervals: [number, number][] = rowsWithRect
        .filter((r) => hasInk(r.el))
        .map((r) => r.clipped)
      for (const el of [...placeholderEls, ...statusEls]) {
        const c = clip(el.getBoundingClientRect())
        if (c) {
          intervals.push(c)
        }
      }
      intervals.sort((a, b) => a[0] - b[0])
      const merged: [number, number][] = []
      for (const [a, b] of intervals) {
        const prev = merged.at(-1)
        if (!prev || a > prev[1]) {
          merged.push([a, b])
        } else if (b > prev[1]) {
          prev[1] = b
        }
      }
      const topGap =
        merged.length > 0
          ? Math.max(0, Math.round(merged[0]![0] - bounds.top))
          : Math.round(bounds.height)
      const bottomGap =
        merged.length > 0
          ? Math.max(0, Math.round(bounds.bottom - merged.at(-1)![1]))
          : Math.round(bounds.height)
      let middleGap = 0
      for (let i = 1; i < merged.length; i += 1) {
        middleGap = Math.max(middleGap, Math.round(merged[i]![0] - merged[i - 1]![1]))
      }

      const folds: VisibleFold[] = []
      column
        .querySelectorAll<HTMLElement>('[data-native-chat-bot-fold-count]')
        .forEach((el, idx) => {
          if (isRowConcealed(el)) {
            return
          }
          const r = el.getBoundingClientRect()
          const count =
            r.width > 0 && r.height > 0 && clip(r) ? Number.parseInt(readText(el), 10) : Number.NaN
          if (Number.isFinite(count)) {
            const rowEl = el.closest<HTMLElement>('[data-native-chat-row-key]')
            folds.push({ key: rowEl?.dataset.nativeChatRowKey || `fold-slot-${idx}`, count })
          }
        })

      const rowKeys: string[] = []
      const rowTops: Record<string, number> = {}
      const scheduledFailureKeys: string[] = []
      let needsYouRowVisible = false
      for (const { el, rect } of rowsWithRect) {
        const key = el.dataset.nativeChatRowKey ?? ''
        rowKeys.push(key)
        if (key) {
          rowTops[key] = Math.round(rect.top - bounds.top)
        }
        const text = readText(el)
        if (/Scheduled/i.test(text) && /couldn['’]t finish/i.test(text)) {
          scheduledFailureKeys.push(key)
        }
        if (!needsYouRowVisible && /Needs you|Which collection/i.test(text)) {
          needsYouRowVisible = true
        }
      }

      const pillEl = document.querySelector<HTMLElement>(
        '[data-native-chat-needs-you-island][data-shown="true"]'
      )
      const textLabels = loadingEls.map(readText)
      const skeletonVisible =
        placeholderEls.length > 0 &&
        !placeholderEls.some((el) => el.closest('[data-native-chat-latest-loading]'))
      const colRect = column.getBoundingClientRect()
      frames.push({
        ms,
        reason,
        hasTranscript: true,
        topGap,
        middleGap,
        bottomGap,
        maxGapAnywhere: Math.max(topGap, middleGap, bottomGap),
        scrollTop: Math.round(scroller.scrollTop),
        foldCounts: folds.map((f) => f.count),
        folds,
        rowKeys,
        rowTops,
        scheduledFailureKeys,
        skeletonVisible,
        loadingLabels: skeletonVisible ? [...textLabels, 'loading-skeleton'] : textLabels,
        latestSpacingPx: latestEl
          ? Math.round(latestEl.getBoundingClientRect().top - colRect.bottom)
          : null,
        workerErrorVisible,
        workerDockText,
        needsYouPillShown: Boolean(pillEl && isVisible(pillEl)),
        needsYouRowVisible
      })
    }

    const onSelection = (): void => sample('selection')
    const observer = new MutationObserver(() => {
      const now = performance.now()
      if (now - lastSampleAt >= 10) {
        lastSampleAt = now
        sample('mutation')
      }
    })
    let timerId: number | null = null
    const begin = (): void => {
      if (stopped) {
        return
      }
      start = performance.now()
      lastSampleAt = start
      document.addEventListener('selectionchange', onSelection)
      observer.observe(document.querySelector('main') ?? document.body, {
        childList: true,
        characterData: true,
        subtree: true
      })
      timerId = window.setInterval(() => ((lastSampleAt = performance.now()), sample('timer')), 16)
      sample('timer')
    }
    if (afterClick) {
      const mc = new MessageChannel()
      mc.port1.onmessage = () => begin()
      mc.port2.postMessage(null)
    } else {
      begin()
    }

    window.__slowChatObserverLatest = () => frames.at(-1) ?? null
    window.__slowChatObserverStop = () => {
      stopped = true
      if (timerId !== null) {
        window.clearInterval(timerId)
      }
      observer.disconnect()
      document.removeEventListener('selectionchange', onSelection)
      return frames
    }
  }, Boolean(options?.clickSidebarBot))
}

export async function stopTranscriptObserver(page: Page): Promise<TranscriptFrame[]> {
  return page.evaluate(() => window.__slowChatObserverStop?.() ?? [])
}

export async function observeRendererWindow(page: Page, durationMs: number): Promise<void> {
  await page.evaluate(
    (ms) =>
      new Promise<void>((resolve) => {
        const deadline = performance.now() + ms
        const timer = window.setInterval(() => {
          if (performance.now() >= deadline) {
            window.clearInterval(timer)
            resolve()
          }
        }, 16)
      }),
    durationMs
  )
}
