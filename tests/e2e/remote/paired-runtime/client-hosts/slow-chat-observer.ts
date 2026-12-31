// High-frequency renderer DOM observer for slow paired Home Chat Electron E2E.
import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import type { TranscriptFrame } from './slow-chat-evaluator'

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
    const inRail = (el: Element) =>
      el.getBoundingClientRect().left < 320 && el.getBoundingClientRect().width > 0
    const direct = Array.from(
      document.querySelectorAll<HTMLElement>('button, [role="button"]')
    ).find((el) => el.innerText.trim() === botName && inRail(el))
    const label = direct
      ? null
      : Array.from(document.querySelectorAll<HTMLElement>('*')).find(
          (el) => el.children.length === 0 && el.textContent?.trim() === botName && inRail(el)
        )
    const group = label?.parentElement?.parentElement?.parentElement
    const target =
      direct ??
      (group &&
        Array.from(group.querySelectorAll<HTMLElement>('button')).find((b) =>
          /Home Chat/i.test(b.textContent ?? '')
        )) ??
      label?.parentElement?.parentElement ??
      null
    target?.click()
    return Boolean(target)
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
      return Boolean(
        c.closest('[inert], [aria-hidden="true"], [data-native-chat-concealed="true"]') ||
        hiddenStyle(c)
      )
    }
    const isVisible = (el: Element): boolean => {
      const r =
        el.closest('[inert], [data-native-chat-concealed="true"]') || hiddenStyle(el)
          ? null
          : el.getBoundingClientRect()
      return Boolean(r && r.width > 0 && r.height > 0)
    }
    const hasInk = (el: Element): boolean => {
      if (readText(el).length > 0) {
        return true
      }
      const s = getComputedStyle(el)
      return (
        s.visibility !== 'hidden' &&
        Number.parseFloat(s.opacity) >= 0.05 &&
        (!/^(|transparent|rgba\(0,\s*0,\s*0,\s*0\))$/.test(s.backgroundColor) ||
          Number.parseFloat(s.borderTopWidth) > 0 ||
          Number.parseFloat(s.borderBottomWidth) > 0)
      )
    }

    const frames: TranscriptFrame[] = []
    const selfMs: number[] = []
    const longTasks: { s: number; e: number }[] = []
    let po: PerformanceObserver | null = null
    let start = performance.now()
    let stopped = false
    let lastSampleAt = -100

    function sample(reason: 'paint' | 'timer' | 'mutation' | 'selection'): void {
      if (stopped) {
        return
      }
      const t0 = performance.now()
      const ms = Math.round(t0 - start)
      let workerErrorVisible = false
      const workerDockText: string[] = []
      for (const el of document.querySelectorAll<HTMLElement>(
        '[data-native-chat-background-tasks]'
      )) {
        const text = readText(el)
        const hasBtn =
          text.length > 0 && Array.from(el.querySelectorAll<HTMLElement>('button')).some(isVisible)
        if (text && (hasBtn || isVisible(el))) {
          if (/workers couldn['’]t load/i.test(text)) {
            workerErrorVisible = true
          }
          if (hasBtn) {
            workerDockText.push(text)
          }
        }
      }

      const scroller = Array.from(
        document.querySelectorAll<HTMLElement>('[data-native-chat-scroll]')
      ).find((el) => isVisible(el) && el.querySelector('[data-native-chat-transcript-column]'))
      const column = scroller?.querySelector<HTMLElement>('[data-native-chat-transcript-column]')
      const frame: TranscriptFrame = {
        ms,
        reason,
        hasTranscript: false,
        topGap: 0,
        middleGap: 0,
        bottomGap: 0,
        maxGapAnywhere: 0,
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
      }
      if (!scroller || !column) {
        const h =
          Math.round(
            document
              .querySelector<HTMLElement>(
                '[data-native-chat-scroll], [data-native-chat-pane], main'
              )
              ?.getBoundingClientRect().height ?? 0
          ) || Math.max(1, Math.round(window.innerHeight))
        frame.topGap = frame.bottomGap = frame.maxGapAnywhere = h
        frames.push(frame)
        selfMs.push(Math.round(performance.now() - t0))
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
        if (!isRowConcealed(el)) {
          const rect = el.getBoundingClientRect()
          const clipped = rect.width > 0 && rect.height > 0 ? clip(rect) : null
          if (clipped) {
            rowsWithRect.push({ el, rect, clipped })
          }
        }
      }
      const qVis = (root: ParentNode, sel: string, pred: (el: HTMLElement) => boolean) =>
        Array.from(root.querySelectorAll<HTMLElement>(sel)).filter(
          (el) => isVisible(el) && pred(el)
        )
      const loadingEls = qVis(
        document,
        '[data-native-chat-latest-loading], [data-native-chat-older-history]',
        (el) => /Loading (latest|earlier|chat|messages)/i.test(readText(el))
      )
      const latestEl = loadingEls.find((el) => el.hasAttribute('data-native-chat-latest-loading'))
      const placeholderEls = qVis(
        scroller,
        '[data-native-chat-placeholder-line], [data-native-chat-skeleton-line], [data-native-chat-loading-placeholder], [data-slot="skeleton"], .animate-pulse',
        hasInk
      )
      const statusEls = qVis(
        document,
        '[data-native-chat-latest-loading], [data-native-chat-older-history], [data-native-chat-activity-line]',
        (el) => readText(el).length > 0
      )
      const intervals = rowsWithRect.filter((r) => hasInk(r.el)).map((r) => r.clipped)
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
      const bh = Math.round(bounds.height)
      frame.hasTranscript = true
      frame.topGap = merged.length > 0 ? Math.max(0, Math.round(merged[0]![0] - bounds.top)) : bh
      frame.bottomGap =
        merged.length > 0 ? Math.max(0, Math.round(bounds.bottom - merged.at(-1)![1])) : bh
      for (let i = 1; i < merged.length; i += 1) {
        frame.middleGap = Math.max(frame.middleGap, Math.round(merged[i]![0] - merged[i - 1]![1]))
      }
      frame.maxGapAnywhere = Math.max(frame.topGap, frame.middleGap, frame.bottomGap)
      frame.scrollTop = Math.round(scroller.scrollTop)
      column
        .querySelectorAll<HTMLElement>('[data-native-chat-bot-fold-count]')
        .forEach((el, idx) => {
          const r = !isRowConcealed(el) ? el.getBoundingClientRect() : null
          const count =
            r && r.width > 0 && r.height > 0 && clip(r)
              ? Number.parseInt(readText(el), 10)
              : Number.NaN
          if (Number.isFinite(count)) {
            const key =
              el.closest<HTMLElement>('[data-native-chat-row-key]')?.dataset.nativeChatRowKey ||
              `fold-slot-${idx}`
            frame.folds.push({ key, count })
            frame.foldCounts.push(count)
          }
        })
      for (const { el, rect } of rowsWithRect) {
        const key = el.dataset.nativeChatRowKey ?? ''
        frame.rowKeys.push(key)
        if (key) {
          frame.rowTops[key] = Math.round(rect.top - bounds.top)
        }
        const text = readText(el)
        if (/Scheduled/i.test(text) && /couldn['’]t finish/i.test(text)) {
          frame.scheduledFailureKeys.push(key)
        }
        frame.needsYouRowVisible ||= /Needs you|Which collection/i.test(text)
      }

      const pillEl = document.querySelector<HTMLElement>(
        '[data-native-chat-needs-you-island][data-shown="true"]'
      )
      const textLabels = loadingEls.map(readText)
      frame.skeletonVisible =
        placeholderEls.length > 0 &&
        !placeholderEls.some((el) => el.closest('[data-native-chat-latest-loading]'))
      frame.loadingLabels = frame.skeletonVisible ? [...textLabels, 'loading-skeleton'] : textLabels
      frame.latestSpacingPx = latestEl
        ? Math.round(latestEl.getBoundingClientRect().top - column.getBoundingClientRect().bottom)
        : null
      frame.needsYouPillShown = Boolean(pillEl && isVisible(pillEl))
      frames.push(frame)
      selfMs.push(Math.round(performance.now() - t0))
    }

    const onSelection = (): void => sample('selection')
    const observer = new MutationObserver(() => {
      const now = performance.now()
      if (now - lastSampleAt >= 4) {
        lastSampleAt = now
        sample('mutation')
      }
    })
    let timerId: number | null = null
    const pushLongTasks = (entries: PerformanceEntryList): void => {
      for (const x of entries) {
        const s = Math.round(x.startTime - start)
        longTasks.push({ s, e: s + Math.round(x.duration) })
      }
    }
    const begin = (): void => {
      if (stopped) {
        return
      }
      start = lastSampleAt = performance.now()
      try {
        po = new PerformanceObserver((list) => pushLongTasks(list.getEntries()))
        po.observe({ entryTypes: ['longtask'] })
      } catch {
        po = null
      }
      document.addEventListener('selectionchange', onSelection)
      observer.observe(document.querySelector('main') ?? document.body, {
        childList: true,
        characterData: true,
        subtree: true
      })
      timerId = window.setInterval(() => ((lastSampleAt = performance.now()), sample('timer')), 6)
      sample('timer')
    }
    if (afterClick) {
      const mc = new MessageChannel()
      mc.port1.onmessage = begin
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
      if (po) {
        pushLongTasks(po.takeRecords())
        po.disconnect()
      }
      for (let i = 1; i < frames.length; i += 1) {
        const [a, b] = [frames[i - 1]!.ms, frames[i]!.ms]
        const lt = longTasks.reduce(
          (acc, t) => (t.e > a && t.s < b ? acc + Math.min(b, t.e) - Math.max(a, t.s) : acc),
          0
        )
        const net = Math.max(0, lt - (selfMs[i] ?? 0))
        if (net > 0) {
          frames[i]!.longTaskMs = net
        }
      }
      return frames
    }
  }, Boolean(options?.clickSidebarBot))
}

export const stopTranscriptObserver = (page: Page): Promise<TranscriptFrame[]> =>
  page.evaluate(() => window.__slowChatObserverStop?.() ?? [])

export const observeRendererWindow = (_page: Page, durationMs: number): Promise<void> =>
  // ast-grep-ignore: test-no-real-time-wait -- deliberate observation window to sample real UI frames over time
  new Promise((resolve) => setTimeout(resolve, durationMs))

export const waitObserverFrame = (
  page: Page,
  predicate: 'loading' | 'needsYouRow' | 'needsYouPill' | 'needsYouPillCleared' | 'worker3',
  timeout = 10_000
): Promise<boolean> =>
  page
    .waitForFunction(
      (k) => {
        const f = window.__slowChatObserverLatest?.()
        return Boolean(
          f &&
          (k === 'loading'
            ? f.loadingLabels.length > 0
            : k === 'needsYouRow'
              ? f.needsYouRowVisible
              : k === 'needsYouPill'
                ? f.needsYouPillShown
                : k === 'needsYouPillCleared'
                  ? !f.needsYouPillShown && f.loadingLabels.length > 0
                  : f.workerDockText.some((t) => /3/.test(t)))
        )
      },
      predicate,
      { timeout, polling: 40 }
    )
    .then(
      () => true,
      () => false
    )
