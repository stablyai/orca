import { expect, test, type Locator } from '@playwright/test'
import { build, type BuildOptions } from 'esbuild'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const CHORDS = ['C', 'D', 'Z', 'R', 'A', 'E', 'W', 'U', 'L']

test.use({ hasTouch: true, isMobile: true, viewport: { width: 320, height: 375 } })

async function readChordTiles(dock: Locator) {
  return dock.getByRole('button', { name: /^Control [A-Z]$/ }).evaluateAll((keys) =>
    keys.map((key) => {
      const box = key.getBoundingClientRect()
      const label = key.firstElementChild
      if (!(label instanceof HTMLElement)) {
        throw new Error('Shortcut needs a visible label')
      }
      const x = box.x + box.width / 2
      const hitsTop = key.contains(document.elementFromPoint(x, box.top + 2))
      const hitsBottom = key.contains(document.elementFromPoint(x, box.bottom - 2))
      return {
        text: label.textContent,
        x: box.x,
        y: box.y,
        right: box.right,
        bottom: box.bottom,
        width: box.width,
        height: box.height,
        unobscured: hitsTop && hitsBottom && Number(getComputedStyle(key).opacity) > 0,
        labelFits: label.scrollWidth <= label.clientWidth,
        fontSize: Number.parseFloat(getComputedStyle(label).fontSize)
      }
    })
  )
}

let script: string
test.beforeAll(async () => {
  const pageBuild = resolve(
    __dirname,
    '../../config/scripts/build/mobile-web-app/build-mobile-web-app-bundle.mjs'
  )
  const { mobileWebAppBuildOptions } = await import(pathToFileURL(pageBuild).href)
  const base: BuildOptions = mobileWebAppBuildOptions([])
  const bundle = await build({
    ...base,
    entryPoints: [
      resolve(
        __dirname,
        '../../mobile/src/terminal/session/accessory-keys/phone-dock-layout.test-fixture.ts'
      )
    ],
    format: 'iife',
    splitting: false,
    write: false,
    plugins: base.plugins?.filter((plugin) => plugin.name !== 'orca-route-manifest'),
    loader: {
      ...base.loader,
      '.png': 'dataurl',
      '.jpg': 'dataurl',
      '.jpeg': 'dataurl',
      '.gif': 'dataurl',
      '.webp': 'dataurl',
      '.svg': 'dataurl',
      '.woff2': 'dataurl'
    },
    logLevel: 'warning'
  })
  script = bundle.outputFiles.find((file) => file.path.endsWith('.js'))!.text
})

async function firstRow(section: Locator) {
  return section.getByRole('button').evaluateAll((keys) => {
    const firstTop = keys[0]?.getBoundingClientRect().top
    return keys.flatMap((key) => {
      const box = key.getBoundingClientRect()
      if (box.top !== firstTop) {
        return []
      }
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
      return [
        {
          label: key.getAttribute('aria-label'),
          bottom: box.bottom,
          height: box.height,
          unobscured: key.contains(hit)
        }
      ]
    })
  })
}

for (const [fontScale, editColumns, functionColumns] of [
  [1, 4, 4],
  [3, 3, 4]
]) {
  test(`nine pinned shortcuts and the first Keys row are simultaneously visible at ${fontScale}× text`, async ({
    page
  }) => {
    await page.setContent(
      `<meta name="viewport" content="width=device-width, initial-scale=1"><body style="margin:0"><div id="root" data-font-scale="${fontScale}"></div></body>`
    )
    await page.waitForFunction(() => window.innerWidth === 320)
    await page.addScriptTag({ content: script })

    const dock = page.getByRole('group', { name: 'More keys' })
    await expect(dock.getByRole('button', { name: /^Control [A-Z]$/ })).toHaveCount(9)
    const first = await readChordTiles(dock)
    const well = await dock.boundingBox()
    expect(well?.height).toBe(289)
    expect(well!.x + well!.width).toBeLessThanOrEqual(320)
    expect(first.map(({ text }) => text)).toEqual(CHORDS.map((key) => `Ctrl+${key}`))
    expect(new Set(first.map(({ x }) => x)).size).toBe(3)
    expect(new Set(first.map(({ y }) => y)).size).toBe(3)
    for (const tile of first) {
      expect(tile).toMatchObject({ unobscured: true, labelFits: true })
      expect(tile.width).toBeGreaterThanOrEqual(48)
      expect(tile.height).toBeGreaterThanOrEqual(48)
      expect(tile.fontSize).toBe(fontScale === 3 ? 18 : 14)
      expect(tile.x).toBeGreaterThanOrEqual(well!.x)
      expect(tile.right).toBeLessThanOrEqual(well!.x + well!.width)
      expect(tile.y).toBeGreaterThanOrEqual(well!.y)
      expect(tile.bottom).toBeLessThanOrEqual(well!.y + well!.height)
    }

    const backspace = page.getByRole('button', { name: 'Backspace' })
    await expect(backspace).toHaveCount(1)
    await expect(dock.getByRole('button', { name: 'Backspace' })).toHaveCount(1)
    const keys = dock.getByRole('heading', { name: 'Keys', exact: true }).locator('..')
    const optionalFontSize = fontScale === 3 ? '19.5px' : '13px'
    await expect(keys.getByText('Esc', { exact: true })).toHaveCSS('font-size', optionalFontSize)
    const editRow = await firstRow(keys)
    expect(editRow).toHaveLength(editColumns)
    expect(editRow.map(({ label }) => label)).toContain('Backspace')
    for (const tile of editRow) {
      expect(tile.unobscured).toBe(true)
      expect(tile.height).toBeGreaterThanOrEqual(48)
      expect(tile.bottom).toBeLessThanOrEqual(well!.y + well!.height)
    }

    const functions = dock
      .getByRole('heading', { name: 'Function keys', exact: true })
      .locator('..')
    await functions.getByRole('button', { name: 'F1', exact: true }).scrollIntoViewIfNeeded()
    await expect(functions.getByText('F1', { exact: true })).toHaveCSS(
      'font-size',
      optionalFontSize
    )
    expect(await firstRow(functions)).toHaveLength(functionColumns)
    expect(await readChordTiles(dock)).toEqual(first)
  })
}
