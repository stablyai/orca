import { expect } from '@stablyai/playwright-test'
import { PNG } from 'pngjs'
import { folderWorkspaceKey } from '../../../src/shared/workspace/identity/workspace-scope'
import { test } from '../desktop/electron-fixtures/orca-app'
import { waitForSessionReady } from '../desktop/renderer-probes/store'

type TileRect = { left: number; top: number; width: number; height: number }
type Rgb = readonly [number, number, number]

function readRgb(png: PNG, x: number, y: number): Rgb {
  const cx = Math.max(0, Math.min(png.width - 1, Math.round(x)))
  const cy = Math.max(0, Math.min(png.height - 1, Math.round(y)))
  const i = (cy * png.width + cx) * 4
  return [png.data[i], png.data[i + 1], png.data[i + 2]]
}

function rgbDiff(a: Rgb, b: Rgb): number {
  return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]))
}

function measureTilePixels(
  png: PNG,
  tileRect: TileRect,
  dpr: number
): {
  innerFill: Rgb
  maxCornerDiffFromRowBg: number
  minEdgeDiffFromRowBg: number
  maxEdgeDiffFromRowBg: number
  minBorderInsetStep: number
  dxCss: number
  dyCss: number
  clipped: boolean
} {
  const pxLeft = Math.round(tileRect.left * dpr)
  const pxTop = Math.round(tileRect.top * dpr)
  const boxW = Math.round(tileRect.width * dpr)
  const boxH = Math.round(tileRect.height * dpr)
  const midX = pxLeft + Math.floor(boxW / 2)
  const midY = pxTop + Math.floor(boxH / 2)
  const rowBg = readRgb(png, pxLeft - Math.round(4 * dpr), midY)

  const corners: readonly Rgb[] = [
    readRgb(png, pxLeft, pxTop),
    readRgb(png, pxLeft + boxW - 1, pxTop),
    readRgb(png, pxLeft, pxTop + boxH - 1),
    readRgb(png, pxLeft + boxW - 1, pxTop + boxH - 1)
  ]
  const leftEdge = readRgb(png, pxLeft, midY)
  const rightEdge = readRgb(png, pxLeft + boxW - 1, midY)
  const topEdge = readRgb(png, midX, pxTop)
  const bottomEdge = readRgb(png, midX, pxTop + boxH - 1)
  const edgeDiffs = [leftEdge, rightEdge, topEdge, bottomEdge].map((e) => rgbDiff(e, rowBg))

  const borderPx = Math.max(1, Math.round(dpr))
  const innerLeft = readRgb(png, pxLeft + borderPx, midY)
  const minBorderInsetStep = Math.min(
    rgbDiff(leftEdge, innerLeft),
    rgbDiff(rightEdge, readRgb(png, pxLeft + boxW - 1 - borderPx, midY)),
    rgbDiff(topEdge, readRgb(png, midX, pxTop + borderPx)),
    rgbDiff(bottomEdge, readRgb(png, midX, pxTop + boxH - 1 - borderPx))
  )

  let minX = boxW
  let maxX = -1
  let minY = boxH
  let maxY = -1
  for (let dy = borderPx; dy < boxH - borderPx; dy += 1) {
    for (let dx = borderPx; dx < boxW - borderPx; dx += 1) {
      const px = readRgb(png, pxLeft + dx, pxTop + dy)
      if (rgbDiff(px, innerLeft) > 25 && rgbDiff(px, rowBg) > 20) {
        if (dx < minX) {
          minX = dx
        }
        if (dx > maxX) {
          maxX = dx
        }
        if (dy < minY) {
          minY = dy
        }
        if (dy > maxY) {
          maxY = dy
        }
      }
    }
  }
  if (maxX < minX || maxY < minY) {
    throw new Error('Expected visible rendered glyph inside avatar tile')
  }

  const idealX = (boxW - 1) / 2
  const idealY = (boxH - 1) / 2
  const clipped =
    minX <= borderPx ||
    maxX >= boxW - borderPx - 1 ||
    minY <= borderPx ||
    maxY >= boxH - borderPx - 1

  return {
    innerFill: innerLeft,
    maxCornerDiffFromRowBg: Math.max(...corners.map((c) => rgbDiff(c, rowBg))),
    minEdgeDiffFromRowBg: Math.min(...edgeDiffs),
    maxEdgeDiffFromRowBg: Math.max(...edgeDiffs),
    minBorderInsetStep,
    dxCss: Number((((minX + maxX) / 2 - idealX) / dpr).toFixed(2)),
    dyCss: Number((((minY + maxY) / 2 - idealY) / dpr).toFixed(2)),
    clipped
  }
}

test('BotAvatarTile centers emoji fallbacks without clipping while preserving tile contours and initials', async ({
  orcaPage: page
}) => {
  await page.setViewportSize({ width: 1280, height: 860 })
  await waitForSessionReady(page)

  const seeded = await page.evaluate(async () => {
    const isRecord = (value: unknown): value is Record<string, unknown> =>
      typeof value === 'object' && value !== null

    const call = async (method: string, params: Record<string, unknown>) => {
      const res: unknown = await window.api.runtime.call({ method, params })
      if (isRecord(res) && res.error) {
        throw new Error(`${method} failed: ${JSON.stringify(res.error)}`)
      }
      return isRecord(res) && isRecord(res.result) ? res.result : {}
    }

    const specs: { name: string; avatar: string | null }[] = [
      { name: 'Atlas', avatar: 'mascot:A1' },
      { name: 'Compass', avatar: '🧭' },
      { name: 'Delta', avatar: null },
      { name: 'Garden', avatar: '🌱' },
      { name: 'Planner', avatar: 'mascot:E1' }
    ]
    const botIds: string[] = []
    for (const spec of specs) {
      const created = await call('bots.create', {
        name: spec.name,
        agent: 'claude',
        avatar: spec.avatar
      })
      const bot = isRecord(created.bot) ? created.bot : null
      if (!bot || typeof bot.id !== 'string') {
        throw new Error('bots.create returned unexpected payload')
      }
      botIds.push(bot.id)
    }
    const createdGroup = await call('bots.groups.create', {
      name: 'Emoji Center Team',
      botIds
    })
    const group = isRecord(createdGroup.group) ? createdGroup.group : null
    if (
      !group ||
      typeof group.id !== 'string' ||
      typeof group.name !== 'string' ||
      typeof group.folderWorkspaceId !== 'string'
    ) {
      throw new Error('bots.groups.create returned unexpected payload')
    }
    return {
      id: group.id,
      name: group.name,
      folderWorkspaceId: group.folderWorkspaceId
    }
  })

  const workspaceKey = folderWorkspaceKey(seeded.folderWorkspaceId)
  await page.evaluate(
    async ({ group, wsKey }) => {
      const store = window.__store!.getState()
      await store.updateSettings({ uiLanguage: 'en', theme: 'light' })
      await store.fetchFolderWorkspaces({ runtimeEnvironmentId: null })
      store.setActiveView('terminal')
      store.setActiveWorktree(wsKey)
      const tab = store.createUnifiedTab(wsKey, 'room', {
        entityId: group.id,
        label: group.name
      })
      store.activateTab(tab.id, { worktreeId: wsKey })
      store.setActiveTabType('agent-session', wsKey)
    },
    { group: seeded, wsKey: workspaceKey }
  )

  const composer = page.locator('[contenteditable="true"]').first()
  await expect(composer).toBeVisible({ timeout: 30_000 })
  await composer.click()

  const listbox = page.locator('[role="listbox"][data-focus-behavior="composer-suggestions"]')
  await page.keyboard.type('@')
  await expect(listbox).toBeVisible()

  const readRows = () =>
    page.evaluate(() => {
      const lb = document.querySelector(
        '[role="listbox"][data-focus-behavior="composer-suggestions"]'
      )
      if (!lb) {
        throw new Error('Missing mention listbox')
      }
      const rows = Array.from(lb.querySelectorAll('[role="option"]')).map((opt) => {
        const icon = opt.children[0]
        const labelWrap = opt.children[1]
        const labelEl = labelWrap?.firstElementChild ?? labelWrap
        if (!icon || !labelEl) {
          throw new Error('Unexpected mention option structure')
        }
        const ir = icon.getBoundingClientRect()
        const lr = labelEl.getBoundingClientRect()
        return {
          text: opt.textContent?.trim() ?? '',
          selected: opt.getAttribute('aria-selected') === 'true',
          icon: { left: ir.left, top: ir.top, width: ir.width, height: ir.height },
          labelLeft: lr.left
        }
      })
      return { dpr: window.devicePixelRatio || 1, rows }
    })

  const verifyTheme = async (theme: 'light' | 'dark') => {
    await page.evaluate(async (nextTheme) => {
      const store = window.__store!.getState()
      await store.updateSettings({ theme: nextTheme })
    }, theme)
    await expect
      .poll(() => page.evaluate(() => document.documentElement.classList.contains('dark')))
      .toBe(theme === 'dark')

    // Ensure selection starts on the first row (Atlas), leaving Compass/Delta/Garden/everyone unselected.
    const stateUnselected = await readRows()
    const byName = (
      rows: typeof stateUnselected.rows,
      name: string
    ): (typeof stateUnselected.rows)[number] => {
      const found = rows.find((row) => row.text.endsWith(name))
      if (!found) {
        throw new Error(`Missing mention row for ${name}`)
      }
      return found
    }

    const atlas = byName(stateUnselected.rows, 'Atlas')
    const compass = byName(stateUnselected.rows, 'Compass')
    const delta = byName(stateUnselected.rows, 'Delta')
    const garden = byName(stateUnselected.rows, 'Garden')
    const planner = byName(stateUnselected.rows, 'Planner')
    const everyone = byName(stateUnselected.rows, 'everyone')

    // Slot sizes and label x-alignment remain untouched across all rows.
    for (const row of [atlas, compass, delta, garden, planner, everyone]) {
      expect(row.icon.width).toBeCloseTo(20, 0)
      expect(row.icon.height).toBeCloseTo(20, 0)
      expect(Math.abs(row.labelLeft - atlas.labelLeft)).toBeLessThanOrEqual(0.5)
    }

    const pngUnselected = PNG.sync.read(await page.screenshot())

    // Everyone keeps its frameless 20x20 layout without any added tile background.
    const everyoneMetrics = measureTilePixels(pngUnselected, everyone.icon, stateUnselected.dpr)
    expect(everyoneMetrics.maxCornerDiffFromRowBg).toBeLessThanOrEqual(2)
    expect(everyoneMetrics.maxEdgeDiffFromRowBg).toBeLessThanOrEqual(2)

    // Emoji fallbacks (Compass, Garden) render centered without clipping and keep original tile border/corners.
    const unselectedCompass = measureTilePixels(pngUnselected, compass.icon, stateUnselected.dpr)
    const unselectedGarden = measureTilePixels(pngUnselected, garden.icon, stateUnselected.dpr)
    for (const metrics of [unselectedCompass, unselectedGarden]) {
      expect(metrics.clipped).toBe(false)
      expect(Math.abs(metrics.dxCss)).toBeLessThanOrEqual(0.75)
      expect(Math.abs(metrics.dyCss)).toBeLessThanOrEqual(0.75)
      expect(metrics.maxCornerDiffFromRowBg).toBeLessThanOrEqual(2)
      expect(metrics.minEdgeDiffFromRowBg).toBeGreaterThanOrEqual(12)
      expect(metrics.minBorderInsetStep).toBeGreaterThanOrEqual(8)
    }

    // Letter fallback (Delta) stays centered, unclipped, with unchanged tile border/corners.
    const deltaMetrics = measureTilePixels(pngUnselected, delta.icon, stateUnselected.dpr)
    expect(deltaMetrics.clipped).toBe(false)
    expect(Math.abs(deltaMetrics.dxCss)).toBeLessThanOrEqual(0.75)
    expect(Math.abs(deltaMetrics.dyCss)).toBeLessThanOrEqual(0.75)
    expect(deltaMetrics.maxCornerDiffFromRowBg).toBeLessThanOrEqual(2)
    expect(deltaMetrics.minBorderInsetStep).toBeGreaterThanOrEqual(8)

    // Move selection onto Compass and verify centering + opaque tile background preservation on selected rows.
    await page.keyboard.press('ArrowDown')
    await expect(listbox.locator('[role="option"][aria-selected="true"]')).toContainText('Compass')
    const stateCompassSelected = await readRows()
    const selectedCompassRow = byName(stateCompassSelected.rows, 'Compass')
    const pngCompassSelected = PNG.sync.read(await page.screenshot())
    const selectedCompass = measureTilePixels(
      pngCompassSelected,
      selectedCompassRow.icon,
      stateCompassSelected.dpr
    )
    expect(selectedCompass.clipped).toBe(false)
    expect(Math.abs(selectedCompass.dxCss)).toBeLessThanOrEqual(0.75)
    expect(Math.abs(selectedCompass.dyCss)).toBeLessThanOrEqual(0.75)
    expect(selectedCompass.maxCornerDiffFromRowBg).toBeLessThanOrEqual(2)
    expect(rgbDiff(selectedCompass.innerFill, unselectedCompass.innerFill)).toBeLessThanOrEqual(2)

    await page.keyboard.press('ArrowUp')
    await expect(listbox.locator('[role="option"][aria-selected="true"]')).toContainText('Atlas')
  }

  await verifyTheme('light')
  await verifyTheme('dark')
})
