import { expect, test, type Page } from '@playwright/test'

async function measurePaletteLayout(page: Page) {
  await page.waitForFunction(
    () => document.documentElement.dataset.fixtureState === 'ready',
    undefined,
    { timeout: 30_000 }
  )
  await page.waitForSelector('[data-slot="command-dialog-content"]', { timeout: 30_000 })
  await page.evaluate(async () => {
    await document.fonts.ready
    const dialog = document.querySelector<HTMLElement>('[data-slot="command-dialog-content"]')
    if (dialog) {
      await Promise.allSettled(dialog.getAnimations({ subtree: true }).map((a) => a.finished))
    }
  })
  return page.evaluate(() => {
    const dialog = document.querySelector<HTMLElement>('[data-slot="command-dialog-content"]')
    if (!dialog) {
      throw new Error('Missing palette dialog')
    }
    const dialogRect = dialog.getBoundingClientRect()
    const textRightInset = (el: Element | null): number | null => {
      if (!el) {
        return null
      }
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      let maxRight = -Infinity
      while (walker.nextNode()) {
        const node = walker.currentNode
        if (!node.textContent?.trim()) {
          continue
        }
        const range = document.createRange()
        range.selectNodeContents(node)
        for (const rect of range.getClientRects()) {
          if (rect.width > 0 && rect.right > maxRight) {
            maxRight = rect.right
          }
        }
      }
      return maxRight === -Infinity ? null : Number((dialogRect.right - maxRight).toFixed(2))
    }

    const filterBtn = dialog.querySelector('[data-cmdk-input-wrapper] button')
    const chipsRow = dialog.querySelector('[data-slot="palette-filter-chips"]')
    const chipsIcon = chipsRow?.querySelector('svg') ?? null
    const clearAllBtn =
      Array.from(dialog.querySelectorAll('button')).find(
        (btn) => btn.textContent?.trim() === 'Clear all'
      ) ?? null
    const footer = dialog.querySelector('[data-slot="palette-footer"]')
    const hintsRow = footer?.firstElementChild ?? null

    const visibleHintRects = hintsRow
      ? Array.from(hintsRow.children)
          .filter((el) => {
            const style = getComputedStyle(el)
            return style.display !== 'none' && el.getBoundingClientRect().width > 0
          })
          .map((el) => el.getBoundingClientRect())
      : []

    // Group by vertical center so key caps and adjacent text labels on the same row count as 1 row.
    const rowCenters: number[] = []
    for (const rect of visibleHintRects) {
      const center = rect.top + rect.height / 2
      if (!rowCenters.some((existing) => Math.abs(existing - center) <= 8)) {
        rowCenters.push(center)
      }
    }

    const lastHint = hintsRow?.lastElementChild ?? null
    return {
      filterBtnBoxRightInset: filterBtn
        ? Number((dialogRect.right - filterBtn.getBoundingClientRect().right).toFixed(2))
        : null,
      chipsLeftInset: chipsIcon
        ? Number((chipsIcon.getBoundingClientRect().left - dialogRect.left).toFixed(2))
        : null,
      clearAllBoxRightInset: clearAllBtn
        ? Number((dialogRect.right - clearAllBtn.getBoundingClientRect().right).toFixed(2))
        : null,
      clearAllTextRightInset: textRightInset(clearAllBtn),
      footerLastHintRightInset: textRightInset(lastHint),
      footerRows: rowCenters.length
    }
  })
}

test('Cmd+J palette aligns Clear all to the 26px right rail and fits default footer hints on one row at 360px', async ({
  page
}) => {
  test.setTimeout(90_000)
  await page.setViewportSize({ width: 360, height: 700 })

  for (const fixture of ['filterOne', 'filterThree', 'filterMany']) {
    await page.goto(`/fixtures.html?id=worktree-jump/WorktreeJumpPalette:${fixture}&theme=dark`, {
      waitUntil: 'domcontentloaded'
    })
    const metrics = await measurePaletteLayout(page)
    expect(metrics.filterBtnBoxRightInset).toBeCloseTo(26, 0)
    expect(metrics.footerLastHintRightInset).toBeCloseTo(26, 0)
    expect(metrics.chipsLeftInset).toBeCloseTo(26, 0)
    expect(metrics.clearAllBoxRightInset).toBeCloseTo(20, 0)
    expect(metrics.clearAllTextRightInset).toBeCloseTo(26, 0)
    expect(metrics.footerRows).toBe(1)
  }

  // Keyboard reachability with 12 active filter chips.
  const clearAll = page.getByRole('button', { name: 'Clear all' })
  await clearAll.focus()
  await expect(clearAll).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(clearAll).toBeHidden()
})

test('Cmd+J palette writes scrollbar gutter only to consumers (never dialog root) including late-mounted filter chips', async ({
  page
}) => {
  test.setTimeout(90_000)
  await page.addInitScript(() => {
    const writes: { slot: string; value: string }[] = []
    const original = CSSStyleDeclaration.prototype.setProperty
    CSSStyleDeclaration.prototype.setProperty = function (
      property: string,
      value: string | null,
      priority?: string
    ) {
      if (property === '--palette-scrollbar-gutter') {
        const el = Array.from(document.querySelectorAll<HTMLElement>('*')).find(
          (node) => node.style === this
        )
        const slot =
          el?.getAttribute('data-slot') ??
          (el?.hasAttribute('data-cmdk-input-wrapper')
            ? 'cmdk-input-wrapper'
            : (el?.tagName ?? 'unknown'))
        writes.push({ slot, value: value ?? '' })
        document.documentElement.dataset.gutterWrites = JSON.stringify(writes)
      }
      return original.call(this, property, value, priority)
    }
  })

  const readGutterWrites = async (): Promise<{ slot: string; value: string }[]> => {
    const raw = await page.evaluate(() => document.documentElement.dataset.gutterWrites ?? '[]')
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return []
    }
    return parsed.flatMap((entry) =>
      typeof entry === 'object' &&
      entry !== null &&
      'slot' in entry &&
      'value' in entry &&
      typeof entry.slot === 'string' &&
      typeof entry.value === 'string'
        ? [{ slot: entry.slot, value: entry.value }]
        : []
    )
  }

  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/fixtures.html?id=worktree-jump/WorktreeJumpPalette:filterNone&theme=dark', {
    waitUntil: 'domcontentloaded'
  })
  await measurePaletteLayout(page)

  // Force a 15px classic scrollbar on the palette list so gutter transitions 0 -> 15.
  await page.addStyleTag({
    content:
      '[cmdk-list] { overflow-y: scroll !important; scrollbar-width: auto !important; scrollbar-color: auto !important; } [cmdk-list]::-webkit-scrollbar { width: 15px !important; display: block !important; background: transparent !important; }'
  })
  await page.waitForFunction(() => {
    const list = document.querySelector<HTMLElement>('[cmdk-list]')
    return Boolean(list && list.offsetWidth - list.clientWidth > 0)
  })
  const classicGutter = await page.evaluate(() => {
    const list = document.querySelector<HTMLElement>('[cmdk-list]')
    return list ? list.offsetWidth - list.clientWidth : 0
  })
  expect(classicGutter).toBeGreaterThan(0)
  await page.waitForTimeout(100)

  const writesAfterClassicScrollbar = await readGutterWrites()
  expect(writesAfterClassicScrollbar.some((w) => w.slot === 'command-dialog-content')).toBe(false)
  expect(writesAfterClassicScrollbar).toEqual([
    { slot: 'cmdk-input-wrapper', value: `${classicGutter}px` },
    { slot: 'palette-footer', value: `${classicGutter}px` }
  ])

  // Open Filter and pick the first project so PaletteFilterChips mounts AFTER gutter is already active.
  await page.getByRole('button', { name: /Filter/ }).click()
  await page.locator('button[role="option"]', { hasText: 'acme/project-01' }).click()
  await page.keyboard.press('Escape')

  const metrics = await measurePaletteLayout(page)
  expect(metrics.filterBtnBoxRightInset).toBeCloseTo(26 + classicGutter, 0)
  expect(metrics.clearAllTextRightInset).toBeCloseTo(26 + classicGutter, 0)
  expect(metrics.footerLastHintRightInset).toBeCloseTo(26 + classicGutter, 0)
  expect(metrics.chipsLeftInset).toBeCloseTo(26, 0)

  const writesAfterChipMount = await readGutterWrites()
  expect(writesAfterChipMount.some((w) => w.slot === 'command-dialog-content')).toBe(false)
  expect(writesAfterChipMount).toEqual([
    { slot: 'cmdk-input-wrapper', value: `${classicGutter}px` },
    { slot: 'palette-footer', value: `${classicGutter}px` },
    { slot: 'palette-filter-chips', value: `${classicGutter}px` }
  ])
})

test('Cmd+J palette hides the conditional task Create workspace hint at <=440px and shows it at wide widths', async ({
  page
}) => {
  test.setTimeout(90_000)
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/fixtures.html?id=worktree-jump/WorktreeJumpPalette:taskSelected&theme=dark', {
    waitUntil: 'domcontentloaded'
  })
  const createHint = page.locator('[data-slot="palette-footer-create-hint"]')
  await expect(createHint).toBeVisible({ timeout: 30_000 })
  const wideMetrics = await measurePaletteLayout(page)
  expect(wideMetrics.footerRows).toBe(1)

  await page.setViewportSize({ width: 440, height: 760 })
  await expect(createHint).toBeHidden()

  await page.setViewportSize({ width: 360, height: 760 })
  await expect(createHint).toBeHidden()
  const narrowMetrics = await measurePaletteLayout(page)
  expect(narrowMetrics.footerRows).toBe(1)
})
