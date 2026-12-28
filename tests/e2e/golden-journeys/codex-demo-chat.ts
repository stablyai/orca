import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, type Locator, type Page } from '@stablyai/playwright-test'
import { test as base } from '../desktop/electron-fixtures/orca-app'

const STUB = path.join(process.cwd(), 'tests', 'e2e', 'fixtures', 'structured-codex-stub.cjs')
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']
const LEVEL_COUNTS = { 'demo-seven': 7, 'demo-six': 6, 'demo-four': 4 }
const T = { timeout: 30_000 }

export type DemoModel = keyof typeof LEVEL_COUNTS
/** What the page shows at one moment: the button's text, and the level and place of the thumb. */
export type PickerState = { button: string; level: string; thumb: string }

export type CodexDemoChat = {
  picker: Locator
  /** Sends a message, waits for its reply, and returns the model and level the agent received. */
  send: () => Promise<{ model: string; effort: string | null }>
  /** Picks a level of the current model, with the picker open. */
  pickLevel: (level: string) => Promise<void>
  /** Picks a model, with the picker open, and waits until the picker settles, on `level` if given. */
  switchTo: (model: DemoModel, level?: string) => Promise<void>
  closePicker: () => Promise<void>
  /** Every state the page goes through from now until, once the returned function is called, it stays the same for a second. */
  watch: () => Promise<() => Promise<PickerState[]>>
}

const readTurns = (stubDir: string) => {
  const log = path.join(stubDir, 'turns.jsonl')
  return existsSync(log)
    ? readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
    : []
}

/** Ends every stub agent, so the chat is at rest. */
export function stopStubAgents(stubDir: string): void {
  for (const pid of new Set(readTurns(stubDir).map((turn) => turn.pid))) {
    try {
      process.kill(pid)
    } catch {
      // It already exited with the app.
    }
  }
}

/** Sets the app up on the stub agent and opens a new chat. */
export async function openDemoChat(page: Page, stubDir: string): Promise<CodexDemoChat> {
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
  await page
    .getByRole('menuitem', { name: /^Codex(?:\s|$)/i })
    .first()
    .click(T)
  return demoChat(page, stubDir)
}

/** The chat already open on the page. */
export function demoChat(page: Page, stubDir: string): CodexDemoChat {
  const chat = page.locator('[data-native-chat-root="true"]').last()
  const slider = page.locator('[data-option-id="effort"] [role="slider"]')
  const settled = async (level?: string) => {
    if (level) {
      await expect(slider).toHaveAttribute('aria-valuenow', String(LEVELS.indexOf(level)))
    }
    await expect(page.locator('[data-busy="true"]')).toHaveCount(0)
  }
  return {
    picker: chat
      .locator('button[aria-haspopup="dialog"]')
      .filter({ has: page.locator('[data-composer-label]') }),
    send: async () => {
      const count = readTurns(stubDir).length + 1
      await chat.getByRole('textbox').click(T)
      await page.keyboard.type('hello')
      await chat.getByRole('button', { name: 'Send', exact: true }).click()
      await expect(chat.getByText(`Stub reply ${count}.`)).toBeVisible(T)
      const { settings } = readTurns(stubDir).at(-1).collaborationMode
      return { model: settings.model, effort: settings.reasoning_effort }
    },
    pickLevel: async (level) => {
      const box = (await page.locator(`[data-effort-stop="${level}"]`).boundingBox(T))!
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      await settled(level)
    },
    switchTo: async (model, level) => {
      await page.locator(`[cmdk-item][data-value="${model}"]`).click(T)
      await expect(slider).toHaveAttribute('aria-valuemax', String(LEVEL_COUNTS[model] - 1))
      await settled(level)
    },
    closePicker: () => page.keyboard.press('Escape'),
    watch: async () => {
      const watching = await page.evaluateHandle((levels) => {
        const read = () => {
          const track = document.querySelector('[data-option-id="effort"] [role="slider"]')
          const label = [
            ...document.querySelectorAll('button[aria-haspopup="dialog"] [data-composer-label]')
          ].at(-1)
          return {
            button: label?.closest('button')?.getAttribute('aria-label') ?? '',
            level: levels[Number(track?.getAttribute('aria-valuenow') ?? -1)] ?? '',
            thumb: track?.querySelector('[data-effort-thumb]')?.parentElement?.style.transform ?? ''
          }
        }
        const states = [read()]
        let changedAt = performance.now()
        // Page changes, not frames: a hidden window paints too rarely to show a short wrong level.
        const observer = new MutationObserver(() => {
          const now = read()
          if (JSON.stringify(now) !== JSON.stringify(states.at(-1))) {
            states.push(now)
            changedAt = performance.now()
          }
        })
        observer.observe(document.body, {
          attributes: true,
          characterData: true,
          childList: true,
          subtree: true
        })
        // The host's answer can come after the picker looks settled, and nothing on the page marks it.
        const stop = async () => {
          changedAt = performance.now()
          while (performance.now() - changedAt < 1_000) {
            await new Promise((resolve) => setTimeout(resolve, 50))
          }
          observer.disconnect()
        }
        return { states, stop }
      }, LEVELS)
      return () =>
        watching.evaluate(async ({ states, stop }) => {
          await stop()
          return states
        })
    }
  }
}

/** A real chat on the stub agent, whose made-up models have 7, 6 and 4 levels. */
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
  codexChat: async ({ orcaPage, stubDir }, provideFixture) => {
    await provideFixture(await openDemoChat(orcaPage, stubDir))
  }
})
