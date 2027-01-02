import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import { chromium } from 'playwright-core'
import { build } from 'vite'

const fixture = resolve('tests/windows-titlebar/fixture.jsx')
const bundle = await build({
  configFile: false,
  root: resolve('src/renderer'),
  logLevel: 'error',
  define: { 'process.env.NODE_ENV': '"production"' },
  resolve: { alias: { '@': resolve('src/renderer/src') } },
  plugins: [
    tailwindcss(),
    {
      name: 'isolate-window-chrome',
      enforce: 'pre',
      resolveId(id, importer) {
        if (importer?.endsWith('/src/renderer/src/App.tsx')) {
          if (id.endsWith('/AppWorkspaceShell')) {
            return fixture
          }
          if (
            id.startsWith('react') ||
            id.endsWith('/tooltip') ||
            /chrome\/(CollapsedSidebarHeaderSpacer|WindowControls|app-window-chrome|use-window-controls-overlay)$/.test(
              id
            )
          ) {
            return
          }
          return resolve('tests/windows-titlebar/stubs.js')
        }
        if (
          /\/(store(\/index|\/actions|\/use-app-store-keys)?|use-translate|useShortcutLabel|workspace-navigation-history|app-rail-navigation|app-rail-layout|ActivityTitlebarControls|right-sidebar-preload|context-menu|bot-workspace|use-bot-now)$/.test(
            id
          )
        ) {
          return resolve('tests/windows-titlebar/stubs.js')
        }
      }
    }
  ],
  build: { write: false, lib: { entry: fixture, formats: ['iife'], name: 'ChromeFixture' } }
})
if (process.argv.includes('--build-only')) {
  process.exit()
}
assert.ok(Array.isArray(bundle))
const { output } = bundle[0]
const css = output.find((file) => file.type === 'asset' && file.fileName.endsWith('.css'))
assert.ok(css?.type === 'asset' && typeof css.source === 'string')

function checkChrome({ drawn, zoom }) {
  const bar = document.querySelector('.titlebar')
  const overlay = document.querySelector('#overlay')
  const controls = [...document.querySelectorAll('.window-controls-btn,#overlay span')]
  const region = (el) => getComputedStyle(el).getPropertyValue('-webkit-app-region')
  const failures = []
  const check = (ok, message) => {
    if (!ok) {
      failures.push(message)
    }
  }
  const buttonWidth = drawn ? 46 : 46 / 1.2 ** zoom
  const boundary = innerWidth - 3 * buttonWidth
  const labels = controls.map((el) => el.ariaLabel || el.textContent)
  check(
    labels.join() === (drawn ? 'Minimize,Maximize,Close' : '−,□,×'),
    `Unexpected caption controls: ${labels.join(', ')}`
  )
  check(bar.getBoundingClientRect().height === 36, 'Expected a 36px title bar')
  check(
    region(bar) === 'drag' && document.elementFromPoint(innerWidth / 2, 18).id === 'titlebar-tabs',
    'Expected draggable space between the tab and right sidebar'
  )
  check(
    document.querySelectorAll('.titlebar button[role=tab]').length === 1 &&
      document.querySelectorAll('.titlebar-icon-button,.sidebar-toggle').length >= 3,
    'Missing title bar actions'
  )
  for (const [index, el] of controls.entries()) {
    const { left, top, width, height } = el.getBoundingClientRect()
    check(
      Math.abs(left - boundary - index * buttonWidth) < 0.1 &&
        Math.abs(width - buttonWidth) < 0.1 &&
        top === 0 &&
        // The overlay stops above the header's 1px bottom line.
        height <= 36 &&
        height >= 35,
      `Incorrect caption bounds: ${labels[index]}`
    )
  }
  for (const el of document.querySelectorAll('button,#overlay span,#titlebar-tabs')) {
    const { left, right, top, width, height } = el.getBoundingClientRect()
    const label = el.ariaLabel || el.id || el.textContent
    check(
      el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && width && height,
      `Hidden: ${label}`
    )
    if (!controls.includes(el)) {
      check(right <= boundary + 0.1, `Overlaps caption area: ${label}`)
    }
    if (el.id === 'titlebar-tabs') {
      continue
    }
    check(
      el.contains(document.elementFromPoint(left + width / 2, top + height / 2)),
      `Covered: ${label}`
    )
    // Tabs own no region; tab-bar-surface.tsx gives the unscrolled strip box no-drag.
    if (el.role !== 'tab' && !overlay?.contains(el)) {
      check(region(el.closest('.window-controls') || el) === 'no-drag', `Draggable: ${label}`)
    }
  }
  if (overlay) {
    // The title bar is transparent over the shell frame.
    const surface = getComputedStyle(bar.closest('[data-shell-card]')).backgroundColor
    const color = getComputedStyle(overlay).backgroundColor
    check(color === surface, `Caption background ${color} differs from title bar ${surface}`)
  }
  return { native: document.body.dataset.native === 'true', failures }
}

const browser = await chromium.launch()
try {
  const failures = []
  for (const { name, drawn, zoom } of [
    { name: 'drawn', drawn: true, zoom: 0 },
    { name: 'overlay', drawn: false, zoom: 0 },
    { name: 'overlay-zoom', drawn: false, zoom: 1 }
  ]) {
    const page = await browser.newPage({
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      viewport: { width: Math.round(960 / 1.2 ** zoom), height: 92 },
      deviceScaleFactor: 1.2 ** zoom
    })
    page.on('pageerror', (error) => failures.push(`${name} ${error.message}`))
    // A dark app on a light OS exposes an overlay that still uses OS defaults.
    await page.setContent(
      '<!doctype html><html class="dark"><body><div id="root"></div></body></html>'
    )
    await page.evaluate(
      (scenario) => {
        Object.assign(document.body.dataset, scenario)
      },
      { drawn, zoom }
    )
    await page.addStyleTag({
      content: css.source
    })
    await page.addScriptTag({ content: output.find((file) => file.type === 'chunk').code })
    const path = `test-results/windows-titlebar/${name}.png`
    await page.screenshot({ path })
    console.log(path)
    const result = await page.evaluate(checkChrome, { drawn, zoom })
    failures.push(...result.failures.map((message) => `${name} ${message}`))
    await page.close()
    if (!result.native) {
      break
    }
  }
  assert.deepEqual(failures, [])
} finally {
  await browser.close()
}
