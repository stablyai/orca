import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { expect, type ElectronApplication, type Page } from '@stablyai/playwright-test'
import { createRestartSession } from '../desktop/electron-fixtures/orca-restart'
import { waitForSessionReady } from '../desktop/renderer-probes/store'
import { cleanupTestRepository } from '../global-teardown'
import { createSeededTestRepo } from '../workspaces/repository-fixtures/seeded-test-repo'
import { dismissSetupScriptPrompts } from '../workspaces/sidebar/sidebar-setup-prompt'
import { findPageByWindowKey } from '../golden-journeys/multi-window/multi-window-golden-assertions'
import {
  attachGitRepo,
  claimNewWindow
} from '../golden-journeys/multi-window/multi-window-golden-steps'
import { test } from '../desktop/electron-fixtures/orca-app'

const SHOT_DIR = process.env.STACKED_PANEL_SHOT_DIR

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOT_DIR) {
    return
  }
  mkdirSync(SHOT_DIR, { recursive: true })
  await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`) })
}

/** Fixes every window's content size, so the stacked travel does not depend on the display's work area. */
async function setWindowContentSize(
  app: ElectronApplication,
  width: number,
  height: number
): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      for (const win of BrowserWindow.getAllWindows()) {
        win.setContentSize(size.width, size.height)
      }
    },
    { width, height }
  )
}

/** The right sidebar's own resize edge (right-sidebar-resize-handle.tsx), in the loaded panel and its
 *  loading cue alike: a separator sitting right on the panel, so one inside it, as the checks list's, never matches. */
function rightSidebarResizeHandle(page: Page): ReturnType<Page['locator']> {
  return page.locator('[data-right-sidebar-open] > [role="separator"].panel-drag-handle')
}

type PanelState = {
  share: number
  width: number
  placement: string
  open: boolean
}

async function readPanelState(page: Page): Promise<PanelState> {
  return page.evaluate(() => {
    const s = window.__store!.getState()
    return {
      share: s.rightSidebarTopShare,
      width: s.rightSidebarWidth,
      placement: s.rightSidebarPlacement,
      open: s.rightSidebarOpen
    }
  })
}

async function stackPanel(page: Page): Promise<void> {
  await page.evaluate(() => {
    const s = window.__store!.getState()
    s.setRightSidebarPlacement('top')
    s.setRightSidebarOpen(true)
  })
  await expect(page.locator('[data-shell-card][data-right-sidebar-stacked]')).toHaveCount(1)
  await expect(page.locator('[data-right-sidebar-open]')).toBeVisible()
}

/** Drag the stacked panel's bottom edge by dy pixels with a real pointer; optionally run `midDrag` before releasing. */
async function dragStackedHandle(
  page: Page,
  dy: number,
  midDrag?: () => Promise<void>
): Promise<void> {
  const handle = rightSidebarResizeHandle(page).first()
  await expect(handle).toBeVisible()
  const box = (await handle.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y + dy / 2, { steps: 4 })
  await page.mouse.move(x, y + dy, { steps: 4 })
  if (midDrag) {
    await midDrag()
  }
  await page.mouse.up()
}

/** The rendered panel height and its share of the shell, read from the DOM (what the user sees). */
async function readRenderedSplit(page: Page): Promise<{ height: number; ratio: number }> {
  return page.evaluate(() => {
    const panel = document.querySelector<HTMLElement>('[data-right-sidebar-open]')!
    const shell = document.querySelector<HTMLElement>('[data-shell-card]')!
    const height = panel.getBoundingClientRect().height
    return { height, ratio: height / shell.clientHeight }
  })
}

/**
 * Drag the stacked edge toward `prefer` (1 = down), by at most `magnitude` and at most the travel the panel has left.
 * The other way is used when the preferred one has no room. With no travel at all (minimum equals maximum, as in a
 * very short window) the split is fixed, so nothing moves and `moved` is false.
 */
async function dragStackedWithRoom(
  page: Page,
  magnitude: number,
  prefer: 1 | -1
): Promise<{ before: number; after: number; moved: boolean }> {
  const handle = rightSidebarResizeHandle(page).first()
  const [now, min, max] = await Promise.all(
    ['aria-valuenow', 'aria-valuemin', 'aria-valuemax'].map(async (name) => {
      const raw = await handle.getAttribute(name)
      expect(raw, `${name} is missing on the resize handle`).not.toBeNull()
      const value = Number(raw)
      expect(Number.isFinite(value), `${name} is not a number: ${raw}`).toBe(true)
      return value
    })
  )
  expect(min <= now && now <= max, `${now} is outside the range ${min}-${max}`).toBe(true)
  const before = (await readRenderedSplit(page)).height
  const travel = (direction: 1 | -1): number => (direction === 1 ? max - now : now - min)
  const direction = travel(prefer) > 0 ? prefer : (-prefer as 1 | -1)
  const distance = Math.min(magnitude, travel(direction))
  if (distance <= 0) {
    expect(min, `no travel from ${now} but the range is ${min}-${max}`).toBe(max)
    return { before, after: before, moved: false }
  }
  await dragStackedHandle(page, direction * distance)
  await expect.poll(async () => (await readRenderedSplit(page)).height).not.toBe(before)
  return { before, after: (await readRenderedSplit(page)).height, moved: true }
}

test('stacked right panel: a drag cancelled by a placement change leaves no stuck drag or loading screen', async ({
  orcaPage,
  electronApp
}) => {
  await waitForSessionReady(orcaPage)
  await setWindowContentSize(electronApp, 1200, 800)
  await stackPanel(orcaPage)
  const before = await readPanelState(orcaPage)
  await shot(orcaPage, 'flow1-1-stacked-before-drag')

  await dragStackedHandle(orcaPage, 60, async () => {
    await expect(orcaPage.locator('.panel-drag-handle.is-dragging')).toHaveCount(1)
    await shot(orcaPage, 'flow1-2-mid-drag')
    await orcaPage.evaluate(() => window.__store!.getState().setRightSidebarPlacement('right'))
    await expect(orcaPage.locator('[data-shell-card][data-right-sidebar-stacked]')).toHaveCount(0)
  })

  await expect(orcaPage.locator('.panel-drag-handle.is-dragging')).toHaveCount(0)
  expect(await orcaPage.evaluate(() => document.body.style.cursor)).toBe('')
  expect(await orcaPage.evaluate(() => document.body.style.userSelect)).toBe('')
  // The cancelled drag must not have saved a height share or a width.
  const after = await readPanelState(orcaPage)
  expect(after.share).toBe(before.share)
  expect(after.width).toBe(before.width)
  // The real panel (not the loading cue) stays on screen and a later drag still works.
  await expect(orcaPage.locator('[data-right-sidebar-open]')).toBeVisible()
  await expect(rightSidebarResizeHandle(orcaPage)).toBeVisible()
  await shot(orcaPage, 'flow1-3-after-cancel-right')
  await orcaPage.evaluate(() => window.__store!.getState().setRightSidebarPlacement('top'))
  // The window is 800px tall here, so there is always room to move.
  const again = await dragStackedWithRoom(orcaPage, 40, 1)
  expect(again.moved).toBe(true)
  expect((await readPanelState(orcaPage)).share).not.toBe(before.share)
  await shot(orcaPage, 'flow1-4-drag-works-again')
})

test('stacked right panel: a drag still moves the panel when it starts at its largest or smallest height', async ({
  orcaPage,
  electronApp
}) => {
  await waitForSessionReady(orcaPage)
  await setWindowContentSize(electronApp, 1200, 800)
  await stackPanel(orcaPage)
  const handle = rightSidebarResizeHandle(orcaPage).first()
  for (const [share, prefer] of [
    [0.99, 1],
    [0.01, -1]
  ] as const) {
    await orcaPage.evaluate(
      (value) => window.__store!.getState().setRightSidebarTopShare(value),
      share
    )
    // The share is clamped to the panel's limits, so the handle starts at its largest or smallest value.
    await expect
      .poll(async () => {
        const [now, limit] = await Promise.all(
          ['aria-valuenow', prefer === 1 ? 'aria-valuemax' : 'aria-valuemin'].map(async (name) =>
            Number(await handle.getAttribute(name))
          )
        )
        return now === limit
      })
      .toBe(true)
    const savedBefore = (await readPanelState(orcaPage)).share
    const { before, after, moved } = await dragStackedWithRoom(orcaPage, 60, prefer)
    expect(moved).toBe(true)
    expect(after).not.toBe(before)
    expect((await readPanelState(orcaPage)).share).not.toBe(savedBefore)
    await shot(orcaPage, `flow1-5-drag-from-${prefer === 1 ? 'max' : 'min'}`)
  }
})

for (const contentHeight of [400, 560]) {
  test(`stacked right panel: drags and a cancelled drag work in a ${contentHeight}px tall window`, async ({
    orcaPage,
    electronApp
  }) => {
    await waitForSessionReady(orcaPage)
    await setWindowContentSize(electronApp, 1200, contentHeight)
    // The window's own minimum height can round one pixel up.
    await expect
      .poll(async () =>
        Math.abs((await orcaPage.evaluate(() => window.innerHeight)) - contentHeight)
      )
      .toBeLessThanOrEqual(2)
    await stackPanel(orcaPage)
    const handle = rightSidebarResizeHandle(orcaPage).first()
    const range = await Promise.all(
      ['aria-valuemin', 'aria-valuemax'].map(async (name) =>
        Number(await handle.getAttribute(name))
      )
    )
    console.log(`short window ${contentHeight}px: handle range ${range.join('-')}`)
    await shot(orcaPage, `flow4-${contentHeight}-stacked`)

    const before = await readPanelState(orcaPage)
    for (const prefer of [1, -1] as const) {
      const shareBefore = (await readPanelState(orcaPage)).share
      const result = await dragStackedWithRoom(orcaPage, 60, prefer)
      if (result.moved) {
        expect(result.after).not.toBe(result.before)
        expect((await readPanelState(orcaPage)).share).not.toBe(shareBefore)
      } else {
        expect(range[0]).toBe(range[1])
      }
    }
    // A drag cancelled by a placement change leaves nothing stuck, whatever the room.
    await dragStackedHandle(orcaPage, 20, async () => {
      await orcaPage.evaluate(() => window.__store!.getState().setRightSidebarPlacement('right'))
      await expect(orcaPage.locator('[data-shell-card][data-right-sidebar-stacked]')).toHaveCount(0)
    })
    await expect(orcaPage.locator('.panel-drag-handle.is-dragging')).toHaveCount(0)
    expect(await orcaPage.evaluate(() => document.body.style.cursor)).toBe('')
    expect((await readPanelState(orcaPage)).width).toBe(before.width)
    await expect(orcaPage.locator('[data-right-sidebar-open]')).toBeVisible()
    await shot(orcaPage, `flow4-${contentHeight}-after-cancel`)
  })
}

test('stacked right panel: collapsed left controls do not overlap the panel header', async ({
  orcaPage
}) => {
  await waitForSessionReady(orcaPage)
  await orcaPage.evaluate(() => window.__store!.getState().setSidebarOpen(false))
  await stackPanel(orcaPage)
  const frame = orcaPage.locator('[data-shell-card]')
  await expect(frame).toHaveAttribute('data-left-header-floating', '')
  await shot(orcaPage, 'flow2-1-left-collapsed')

  const measured = await orcaPage.evaluate(() => {
    const frameEl = document.querySelector<HTMLElement>('[data-shell-card]')!
    const header = document.querySelector<HTMLElement>('.right-sidebar-header-drag')!
    const titlebar = document.querySelector<HTMLElement>(
      '[data-shell-card] .titlebar-left-floating, [data-shell-card] .titlebar'
    )!
    const controls = titlebar.getBoundingClientRect()
    const overlaps = Array.from(
      header.querySelectorAll<HTMLElement>('button, [role="tab"], a')
    ).filter((el) => {
      const r = el.getBoundingClientRect()
      return (
        r.width > 0 &&
        r.left < controls.right &&
        r.right > controls.left &&
        r.top < controls.bottom &&
        r.bottom > controls.top
      )
    }).length
    return {
      overlaps,
      variable: frameEl.style.getPropertyValue('--collapsed-sidebar-header-width'),
      marginLeft: getComputedStyle(header).marginLeft,
      headerLeft: header.getBoundingClientRect().left,
      controlsRight: titlebar.getBoundingClientRect().right,
      controlsWidth: titlebar.getBoundingClientRect().width
    }
  })
  console.log('flow2 measured', JSON.stringify(measured))
  expect(Number.parseFloat(measured.variable)).toBeGreaterThan(0)
  expect(Number.parseFloat(measured.marginLeft)).toBeGreaterThan(0)
  expect(measured.overlaps).toBe(0)
  expect(measured.headerLeft).toBeGreaterThanOrEqual(measured.controlsRight - 1)

  // Opening the left sidebar removes the floating state, so the header starts at the panel edge again.
  await orcaPage.evaluate(() => window.__store!.getState().setSidebarOpen(true))
  await expect(frame).not.toHaveAttribute('data-left-header-floating', '')
  const openMargin = await orcaPage.evaluate(
    () => getComputedStyle(document.querySelector('.right-sidebar-header-drag')!).marginLeft
  )
  expect(Number.parseFloat(openMargin)).toBe(0)
  await shot(orcaPage, 'flow2-2-left-open')
})

test('stacked right panel: one seam spans the panel, and no frame shadow shows through the card', async ({
  orcaPage
}) => {
  await waitForSessionReady(orcaPage)
  // Put back what this test changes, so later tests in the same app start as before, even if it fails.
  const start = await orcaPage.evaluate(() => ({
    position: window.__store!.getState().activityBarPosition,
    background: document.documentElement.getAttribute('data-theme-background')
  }))
  try {
    await stackPanel(orcaPage)
    for (const position of ['top', 'side'] as const) {
      await orcaPage.evaluate((next) => {
        window.__store!.getState().setActivityBarPosition(next)
      }, position)
      await expect(
        orcaPage.locator('[data-right-sidebar-open] > .side-activity-bar-windows-inset')
      ).toHaveCount(position === 'side' ? 1 : 0)
      const seam = await orcaPage.evaluate(() => {
        const panel = document.querySelector('[data-right-sidebar-open]')!
        const card = document.querySelector('[data-workspace-shell-content]')!
        const bounds = panel.getBoundingClientRect()
        const drawn = [...panel.children]
          // A fractional display scale computes the 1px line as less (0.67px at 150%).
          .filter((child) => getComputedStyle(child).borderBottomWidth !== '0px')
          .map((child) => ({
            rect: child.getBoundingClientRect(),
            color: getComputedStyle(child).borderBottomColor
          }))
        return {
          panel: { width: bounds.width, bottom: bounds.bottom },
          drawnWidth: drawn.reduce((sum, { rect }) => sum + rect.width, 0),
          bottoms: drawn.map(({ rect }) => rect.bottom),
          colors: [
            ...new Set([...drawn.map(({ color }) => color), getComputedStyle(card).borderLeftColor])
          ]
        }
      })
      expect(seam.drawnWidth).toBeCloseTo(seam.panel.width, 0)
      for (const bottom of seam.bottoms) {
        expect(bottom).toBeCloseTo(seam.panel.bottom, 0)
      }
      expect(seam.colors).toHaveLength(1)
      await shot(orcaPage, `seam-${position}`)
    }

    const shadow = await orcaPage.evaluate(() => {
      document.documentElement.setAttribute('data-theme-background', '')
      return getComputedStyle(document.querySelector('.app-shell-frame')!).boxShadow
    })
    expect(shadow).toBe('none')
  } finally {
    await orcaPage.evaluate((saved) => {
      window.__store!.getState().setActivityBarPosition(saved.position)
      if (saved.background === null) {
        document.documentElement.removeAttribute('data-theme-background')
      } else {
        document.documentElement.setAttribute('data-theme-background', saved.background)
      }
    }, start)
  }
})

// oxlint-disable-next-line no-empty-pattern -- Playwright test callbacks require object destructuring here.
test('stacked right panel: each window keeps its own split and gets it back after a restart', async ({}, testInfo) => {
  test.setTimeout(300_000)
  const repoPath = createSeededTestRepo({ publishPath: false })
  const session = createRestartSession(testInfo)
  let app: ElectronApplication | undefined
  try {
    const first = await session.launch()
    app = first.app
    const mainPage = first.page
    await waitForSessionReady(mainPage)
    await dismissSetupScriptPrompts(mainPage)
    const repo = await attachGitRepo(mainPage, repoPath, 2)
    const wtOther = repo.worktreeIds.find((id) => id !== repo.primaryWorktreeId)!

    const popKey = await claimNewWindow(mainPage, {
      kind: 'workspace',
      hostId: 'local',
      workspaceKey: wtOther
    })
    const popPage = await findPageByWindowKey(app, popKey)
    await popPage.waitForLoadState('domcontentloaded')
    await waitForSessionReady(popPage)

    await setWindowContentSize(app, 1200, 800)
    await stackPanel(mainPage)
    await stackPanel(popPage)
    const mainStart = await readPanelState(mainPage)
    const popStart = await readPanelState(popPage)
    await shot(mainPage, 'flow3-1-main-start')
    await shot(popPage, 'flow3-1-pop-start')

    // Resize only the pop-out window with a real drag.
    const popDrag = await dragStackedWithRoom(popPage, 70, 1)
    const popResized = await readPanelState(popPage)
    expect(popDrag.moved).toBe(true)
    expect(popResized.share).not.toBe(popStart.share)
    await expect
      .poll(async () => (await readPanelState(mainPage)).share, {
        timeout: 5_000
      })
      .toBe(mainStart.share)
    await shot(mainPage, 'flow3-2-main-after-pop-resize')
    await shot(popPage, 'flow3-2-pop-after-resize')

    // Then resize main differently; the pop-out keeps its own value.
    const mainDrag = await dragStackedWithRoom(mainPage, 40, -1)
    const mainResized = await readPanelState(mainPage)
    expect(mainDrag.moved).toBe(true)
    expect(mainResized.share).not.toBe(mainStart.share)
    expect(mainResized.share).not.toBe(popResized.share)
    expect((await readPanelState(popPage)).share).toBe(popResized.share)
    console.log('flow3 shares', JSON.stringify({ mainStart, popStart, mainResized, popResized }))

    const mainSplit = await readRenderedSplit(mainPage)
    const popSplit = await readRenderedSplit(popPage)

    // Let the renderer's debounced UI writes reach main before quitting.
    await mainPage.waitForTimeout(3_000)
    await app.evaluate(({ app: electronApp }) => {
      setImmediate(() => electronApp.quit())
    })
    await session.close(app)
    app = undefined

    const second = await session.launch()
    app = second.app
    const restoredMain = second.page
    await waitForSessionReady(restoredMain)
    const restoredPop = await findPageByWindowKey(app, popKey, 45_000)
    await restoredPop.waitForLoadState('domcontentloaded')
    await waitForSessionReady(restoredPop)
    console.log(
      'flow3 restored',
      JSON.stringify({
        main: await readPanelState(restoredMain),
        pop: await readPanelState(restoredPop)
      })
    )
    await expect
      .poll(async () => (await readPanelState(restoredMain)).share, {
        timeout: 15_000
      })
      .toBe(mainResized.share)
    await expect
      .poll(async () => (await readPanelState(restoredPop)).share, {
        timeout: 15_000
      })
      .toBe(popResized.share)
    // The drawn split, not only the saved value, comes back: still stacked, with the same share of the shell.
    for (const [page, split] of [
      [restoredMain, mainSplit],
      [restoredPop, popSplit]
    ] as const) {
      await expect(page.locator('[data-shell-card][data-right-sidebar-stacked]')).toHaveCount(1)
      await expect
        .poll(async () => Math.abs((await readRenderedSplit(page)).ratio - split.ratio), {
          timeout: 15_000
        })
        .toBeLessThan(0.01)
    }
    await shot(restoredMain, 'flow3-3-main-restored')
    await shot(restoredPop, 'flow3-3-pop-restored')
  } finally {
    try {
      await session.dispose(app)
    } finally {
      // publishPath: false keeps this repo out of the global cleanup, so remove it and its worktree here.
      if (existsSync(repoPath)) {
        cleanupTestRepository(repoPath)
      }
    }
  }
})
