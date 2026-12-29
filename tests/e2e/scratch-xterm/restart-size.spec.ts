import path from 'node:path'
import { expect, type ElectronApplication, type Page } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import { createRestartSession } from '../desktop/electron-fixtures/orca-restart'
import { waitForActivePanePtyId } from '../terminal/input/terminal'
import { nodeTerminalCommand } from '../terminal/input/terminal-node-command'
import {
  bootstrapFirstLaunch,
  bootstrapRestoredLaunch,
  seededRepoPathOrSkip
} from '../terminal/retention/terminal-restart-persistence'

const state = (page: Page) =>
  page.evaluate(() => {
    const s = window.__store!.getState()
    const t = window.__paneManagers?.get(s.activeTabId!)?.getPanes()[0]?.terminal
    if (!t) return null
    const b = t.buffer.active
    let first = ''
    for (let y = 0; y < b.length && !first; y++) if (!b.getLine(y)!.isWrapped) first = b.getLine(y)!.translateToString(true).slice(0, 12)
    return { size: `${t.cols}x${t.rows}`, base: b.baseY, cur: b.cursorY, first, tail: b.getLine(b.baseY + b.cursorY)?.translateToString(true) ?? '' }
  })
const size = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow, screen }) => ({ win: BrowserWindow.getAllWindows().map((w) => ({ c: w.getContentSize(), max: w.isMaximized() })), display: screen.getPrimaryDisplay().workAreaSize }))
const setSize = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) w.setContentSize(1280, 800) })
const watch = (page: Page) =>
  page.evaluate(() => {
    const log: string[] = ((window as any).__xr = [])
    const t0 = performance.now()
    setInterval(() => {
      const t = window.__paneManagers?.get(window.__store!.getState().activeTabId!)?.getPanes()[0]?.terminal
      const v = t ? `${t.cols}x${t.rows} base=${t.buffer.active.baseY} cur=${t.buffer.active.cursorY}` : 'no pane'
      if (!log.length || !log.at(-1)!.endsWith(v)) log.push(`${Math.round(performance.now() - t0)}ms ${v}`)
    }, 5)
  })

for (const resize of [true, false])
  for (let i = 0; i < 5; i++)
    // oxlint-disable-next-line no-empty-pattern
    test(`restart resize=${resize} ${i}`, async ({}, info) => {
      test.setTimeout(240_000)
      const session = createRestartSession(info)
      let app: ElectronApplication | undefined
      const tag = `XR resize=${resize} #${i}`
      try {
        const first = await session.launch()
        app = first.app
        console.log(tag, 'launch1', JSON.stringify(await size(app)))
        await setSize(app)
        const { worktreeId, ptyId } = await bootstrapFirstLaunch(first.page, seededRepoPathOrSkip())
        await first.page.evaluate(() => window.__store!.getState().updateSettings({ terminalGpuAcceleration: 'off' }))
        const cmd = nodeTerminalCommand([path.join(process.cwd(), 'tests/e2e/scratch-xterm/scenes.cjs')])
        await first.page.evaluate(([id, c]) => window.api.pty.write(id, `${c}\r`, 'driving'), [ptyId, cmd] as const)
        await expect.poll(async () => (await state(first.page))?.tail, { timeout: 60_000 }).toContain('SCENE-0-DONE')
        const pty = await waitForActivePanePtyId(first.page)
        await first.page.evaluate((id) => window.api.pty.write(id, '4', 'driving'), pty)
        await expect.poll(async () => (await state(first.page))?.tail, { timeout: 60_000 }).toContain('SCENE-4-DONE')
        await first.page.waitForTimeout(1500)
        console.log(tag, 'before', JSON.stringify(await state(first.page)))
        await session.close(app)
        const next = await session.launch()
        app = next.app
        await watch(next.page)
        console.log(tag, 'launch2', JSON.stringify(await size(app)))
        if (resize) await setSize(app)
        await bootstrapRestoredLaunch(next.page, worktreeId)
        await expect.poll(async () => (await state(next.page))?.tail, { timeout: 60_000 }).toContain('SCENE-4-DONE')
        await next.page.waitForTimeout(4000)
        console.log(tag, 'after', JSON.stringify(await state(next.page)))
        console.log(tag, 'timeline', JSON.stringify(await next.page.evaluate(() => (window as any).__xr)))
      } finally {
        await session.dispose(app)
      }
    })
