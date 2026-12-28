import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, type ElectronApplication, type Page } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import { createRestartSession } from '../desktop/electron-fixtures/orca-restart'
import { focusActiveTerminalInput, waitForActivePanePtyId } from '../terminal/input/terminal'
import { nodeTerminalCommand } from '../terminal/input/terminal-node-command'
import {
  bootstrapFirstLaunch,
  bootstrapRestoredLaunch,
  seededRepoPathOrSkip
} from '../terminal/retention/terminal-restart-persistence'

const OUT = process.env.XR_OUT ?? path.join(process.cwd(), 'xr-out')
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

const setSize = (app: ElectronApplication, w: number, h: number) =>
  app.evaluate(({ BrowserWindow }, [w, h]) => {
    for (const win of BrowserWindow.getAllWindows()) win.setContentSize(w, h)
  }, [w, h] as const)

function readPane(page: Page) {
  return page.evaluate(() => {
    const tab = window.__store!.getState().activeTabId!
    const manager = window.__paneManagers!.get(tab)!
    const pane = (manager.getActivePane() ?? manager.getPanes()[0])!
    const t = pane.terminal
    const b = t.buffer.active
    const rows: string[] = []
    for (let y = 0; y < b.length; y++) {
      const line = b.getLine(y)!
      let row = `${line.isWrapped ? 'W' : '.'}${line.length}|`
      let last = ''
      for (let x = 0; x < line.length; x++) {
        const c = line.getCell(x) as any
        const e = c.extended
        const style = `${c.fg},${c.bg},${e?.underlineStyle ?? ''},${e?.underlineColor ?? ''},${e?.urlId ?? ''}`
        if (style !== last) { row += `\u0001${style}\u0002`; last = style }
        row += `${c.getChars() || '\u0000'}${c.getWidth()}`
      }
      rows.push(row)
    }
    t.options.cursorBlink = false
    if (!document.getElementById('xr-style')) {
      const el = document.createElement('style')
      el.id = 'xr-style'
      el.textContent = '[role=tooltip],[data-radix-popper-content-wrapper]{display:none!important}'
      document.head.append(el)
    }
    const box = pane.container.querySelector('.xterm-screen')!.getBoundingClientRect()
    // Uncover the terminal: hide app popups that float over it, keep the Find bar.
    for (let px = box.x + 4; px < box.right; px += 20)
      for (let py = box.y + 4; py < box.bottom; py += 20)
        for (let g = 0; g < 5; g++) {
          const el = document.elementFromPoint(px, py)
          if (!el || pane.container.contains(el) || el.closest('[data-terminal-search-root]')) break
          let top: Element = el
          while (top.parentElement && !top.parentElement.contains(pane.container)) top = top.parentElement
          ;(top as HTMLElement).style.setProperty('display', 'none', 'important')
        }
    return {
      cells: `${t.cols}x${t.rows} ${b.type} base=${b.baseY} view=${b.viewportY} cur=${b.cursorX},${b.cursorY}\n${rows.join('\n')}`,
      text: rows.length,
      tail: t.buffer.active.getLine(b.baseY + b.cursorY)?.translateToString(true) ?? '',
      selection: t.getSelection(),
      webgl: manager.hasWebglRenderer(pane.id),
      box: { x: box.x, y: box.y, width: box.width, height: box.height }
    }
  })
}

async function settled(page: Page) {
  let prev: { png: Buffer; cells: string } | null = null
  for (let i = 0; i < 40; i++) {
    const pane = await readPane(page)
    const png = await page.screenshot({ clip: pane.box, animations: 'disabled', caret: 'hide' })
    if (prev && prev.cells === pane.cells && prev.png.equals(png)) return { ...pane, png, stable: true }
    prev = { png, cells: pane.cells }
    await page.waitForTimeout(350)
  }
  return { ...(await readPane(page)), png: prev!.png, stable: false }
}

for (const gpu of ['off', 'on'] as const) {
  // oxlint-disable-next-line no-empty-pattern
  test(`screen gpu=${gpu}`, async ({}, info) => {
    test.setTimeout(420_000)
    if (gpu === 'on') process.env.XR_GPU = '1'
    else delete process.env.XR_GPU
    const dir = path.join(OUT, `${process.env.XR_SIDE ?? 'x'}-${info.repeatEachIndex}`, `gpu-${gpu}`)
    mkdirSync(dir, { recursive: true })
    const session = createRestartSession(info)
    let n = 0
    const record = async (page: Page, name: string) => {
      const r = await settled(page)
      const id = `${String(++n).padStart(2, '0')}-${name}`
      writeFileSync(path.join(dir, `${id}.png`), r.png)
      writeFileSync(path.join(dir, `${id}.cells`), `${r.cells}\nSELECTION ${JSON.stringify(r.selection)}`)
      console.log(`${id} ${r.cells.split('\n')[0]} webgl=${r.webgl} stable=${r.stable} sel=${r.selection.length}`)
      expect(r.webgl).toBe(gpu === 'on')
      return r
    }
    const scene = async (page: Page, k: number) => {
      const pty = await waitForActivePanePtyId(page)
      await page.evaluate(([id, k]) => window.api.pty.write(id, k, 'driving'), [pty, String(k)] as const)
      await expect.poll(async () => (await readPane(page)).tail, { timeout: 60_000 }).toContain(`SCENE-${k}-DONE`)
    }
    let app: ElectronApplication | undefined
    try {
      const first = await session.launch()
      app = first.app
      let page = first.page
      await setSize(app, 1280, 800)
      const { worktreeId, ptyId } = await bootstrapFirstLaunch(page, seededRepoPathOrSkip())
      await page.evaluate((gpu) => window.__store!.getState().updateSettings({ terminalGpuAcceleration: gpu }), gpu)
      const cmd = nodeTerminalCommand([path.join(process.cwd(), 'tests/e2e/scratch-xterm/scenes.cjs')])
      await page.evaluate(([id, c]) => window.api.pty.write(id, `${c}\r`, 'driving'), [ptyId, cmd] as const)
      await expect.poll(async () => (await readPane(page)).tail, { timeout: 60_000 }).toContain('SCENE-0-DONE')

      await scene(page, 1)
      const c = await record(page, 'colours')
      await scene(page, 2)
      await record(page, 'wide')
      await scene(page, 3)
      await record(page, 'links')
      await page.mouse.move(c.box.x + 40, c.box.y + 8)
      await page.waitForTimeout(600)
      expect((await record(page, 'link-hover')).cells).toBeTruthy()
      await page.mouse.move(c.box.x + 200, c.box.y + 24)
      await page.waitForTimeout(600)
      await record(page, 'url-hover')
      await page.mouse.move(c.box.x + 200, c.box.y + 56)
      await page.waitForTimeout(600)
      await record(page, 'wrapped-link-hover')
      await page.mouse.move(c.box.x + c.box.width - 60, c.box.y + c.box.height - 40)
      await scene(page, 5)
      await record(page, 'tui')
      await scene(page, 4)
      await record(page, 'scroll-bottom')
      await page.mouse.move(c.box.x + 60, c.box.y + 60)
      await page.mouse.down()
      await page.mouse.move(c.box.x + 400, c.box.y + 300, { steps: 8 })
      await page.mouse.up()
      await record(page, 'selection')
      const pane = (fn: string) =>
        page.evaluate((fn) => {
          const m = window.__paneManagers!.get(window.__store!.getState().activeTabId!)!
          const t = m.getPanes()[0]!.terminal
          if (fn === 'all') t.selectAll()
          else if (fn === 'clear') t.clearSelection()
          else t.scrollToLine(Number(fn))
        }, fn)
      await pane('all')
      expect((await record(page, 'select-all')).selection.length).toBeGreaterThan(50_000)
      await pane('clear')
      await pane('700')
      await record(page, 'scrolled')

      await focusActiveTerminalInput(page)
      await page.keyboard.press(`${MOD}+f`)
      const search = page.locator('[data-terminal-search-root] input')
      for (const q of ['needle', '漢字', 'e\u0301clair']) {
        await search.fill(q)
        await page.waitForTimeout(500)
        await record(page, `find-${n}`)
        await search.press('Enter')
        await search.press('Enter')
        await search.press('Shift+Enter')
        await page.waitForTimeout(300)
        await record(page, `find-next-${n}`)
      }
      await search.press('Escape')
      await pane('clear')
      await record(page, 'find-closed')

      for (const [w, h] of [[900, 800], [1500, 700], [760, 500], [1280, 800]] as const) {
        await setSize(app, w, h)
        await page.waitForTimeout(700)
        await record(page, `resize-${w}`)
        await pane('300')
        await record(page, `resize-${w}-scrolled`)
        await pane('999999')
      }

      for (const k of [4, 2, 5]) {
        await scene(page, k)
        await record(page, `before-restart-${k}`)
        await session.close(app)
        app = undefined
        const next = await session.launch()
        app = next.app
        page = next.page
        await setSize(app, 1280, 800)
        await bootstrapRestoredLaunch(page, worktreeId)
        await expect.poll(async () => (await readPane(page)).tail, { timeout: 60_000 }).toContain(`SCENE-${k}-DONE`)
        await page.waitForTimeout(1500)
        await record(page, `restored-${k}`)
      }
    } finally {
      await session.dispose(app)
    }
  })
}
