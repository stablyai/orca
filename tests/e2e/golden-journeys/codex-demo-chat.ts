import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, type Locator, type Page } from '@stablyai/playwright-test'
import { test as base } from '../desktop/electron-fixtures/orca-app'

const STUB = path.join(process.cwd(), 'tests', 'e2e', 'fixtures', 'structured-codex-stub.cjs')
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']
const T = { timeout: 30_000 }

export type CodexDemoChat = {
  page: Page
  slider: Locator
  picker: Locator
  /** Sends a message, waits for its reply, and returns the model and level the agent received. */
  send: () => Promise<{ model: string; effort: string | null }>
  pickModel: (model: string) => Promise<void>
  stopCentre: (level: string) => Promise<[number, number]>
  /** Waits until the open picker shows `level` of `levelCount` levels with nothing left to save. */
  showsLevel: (level: string, levelCount: number) => Promise<void>
}

/** A real chat on the stub agent, whose made-up models have 7 levels with Fast and 6 with a speed list. */
export const test = base.extend<{ stubDir: string; codexChat: CodexDemoChat }>({
  // oxlint-disable-next-line no-empty-pattern -- Playwright fixture callbacks require object destructuring here.
  stubDir: async ({}, provideFixture) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'orca-codex-demo-e2e-'))
    const command = `"${process.execPath}" "${STUB}" "${path.join(dir, 'turns.jsonl')}"`
    writeFileSync(path.join(dir, 'codex.cmd'), `@echo off\r\n${command} %*\r\n`)
    writeFileSync(path.join(dir, 'codex'), `#!/bin/sh\nexec ${command} "$@"\n`)
    chmodSync(path.join(dir, 'codex'), 0o755)
    await provideFixture(dir)
    rmSync(dir, { recursive: true, force: true })
  },
  launchEnv: async ({ stubDir }, provideFixture) => {
    const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
    await provideFixture({ [pathKey]: `${stubDir}${path.delimiter}${process.env[pathKey] ?? ''}` })
  },
  codexChat: async ({ orcaPage: page, stubDir }, provideFixture) => {
    const command = path.join(stubDir, process.platform === 'win32' ? 'codex.cmd' : 'codex')
    await page.evaluate(async (codex) => {
      await window.api.starNag.complete()
      const state = window.__store!.getState()
      await state.updateSettings({
        nativeChatProviders: { codex: true },
        defaultTuiAgent: 'codex',
        checkAgentCliUpdates: false,
        agentCmdOverrides: { codex }
      })
      state.setSidebarOpen(false)
      state.setRightSidebarOpen(false)
    }, command)
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.getByRole('button', { name: 'New tab', exact: true }).last().click()
    const item = page.getByRole('menuitem', { name: /^Codex(?:\s|$)/i }).first()
    await item.click(T)
    const chat = page.locator('[data-native-chat-root="true"]').last()
    const slider = page.locator('[data-option-id="effort"] [role="slider"]')
    let sent = 0
    await provideFixture({
      page,
      slider,
      picker: chat
        .locator('button[aria-haspopup="dialog"]')
        .filter({ has: page.locator('[data-composer-label]') }),
      send: async () => {
        sent += 1
        await chat.getByRole('textbox').click(T)
        await page.keyboard.type('hello')
        await chat.getByRole('button', { name: 'Send', exact: true }).click()
        await expect(chat.getByText(`Stub reply ${sent}.`)).toBeVisible(T)
        const turns = readFileSync(path.join(stubDir, 'turns.jsonl'), 'utf8').trim().split('\n')
        const { settings } = JSON.parse(turns.at(-1)!).collaborationMode
        return { model: settings.model, effort: settings.reasoning_effort }
      },
      pickModel: (model) => page.locator(`[cmdk-item][data-value="${model}"]`).click(T),
      stopCentre: async (level) => {
        const box = (await page.locator(`[data-effort-stop="${level}"]`).boundingBox())!
        return [box.x + box.width / 2, box.y + box.height / 2]
      },
      showsLevel: async (level, levelCount) => {
        await expect(slider).toHaveAttribute('aria-valuemax', String(levelCount - 1))
        await expect(slider).toHaveAttribute('aria-valuenow', String(LEVELS.indexOf(level)))
        await expect(page.locator('[data-busy="true"]')).toHaveCount(0)
      }
    })
  }
})
