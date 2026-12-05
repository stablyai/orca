import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import type { TypingLatencySummary } from './multi-window-latency-probe'

export type ClaudeStubFixture = {
  readonly binDir: string
  readonly wrapperPath: string
  readonly launchLogPath: string
}

type ComposerTypingProbeState = {
  samples: [number, number][]
  pending: { t: number; len: number; parsedAt?: number } | null
  cleanup: () => void
}

declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Global Window augmentation requires an interface declaration.
  interface Window {
    __mwFirstBotChatFrame?: number
    __mwBudgetComposerTyping?: ComposerTypingProbeState
  }
}

const round1 = (value: number): number => Math.round(value * 10) / 10

function percentile(values: readonly number[], q: number): number {
  if (values.length === 0) {
    return 0
  }
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.floor(q * sorted.length))
  return round1(sorted[index]!)
}

/** Write an executable `claude` wrapper around structured-claude-stub.cjs inside `rootDir`. */
export function installClaudeStubBin(rootDir: string): ClaudeStubFixture {
  const binDir = path.join(rootDir, 'stub-bin')
  mkdirSync(binDir, { recursive: true })
  const stubPath = path.join(
    process.cwd(),
    'tests',
    'e2e',
    'fixtures',
    'structured-claude-stub.cjs'
  )
  const launchLogPath = path.join(rootDir, 'claude-stub-launches.jsonl')
  if (process.platform === 'win32') {
    const wrapperPath = path.join(binDir, 'claude.cmd')
    writeFileSync(
      wrapperPath,
      `@echo off\r\n"${process.execPath}" "${stubPath}" "${launchLogPath}" %*\r\n`
    )
    return { binDir, wrapperPath, launchLogPath }
  }
  const wrapperPath = path.join(binDir, 'claude')
  writeFileSync(
    wrapperPath,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(stubPath)} ${JSON.stringify(launchLogPath)} "$@"\n`
  )
  chmodSync(wrapperPath, 0o755)
  return { binDir, wrapperPath, launchLogPath }
}

/** Measure keydown -> input -> rAF painted latency in the active bot chat composer while another window streams. */
export async function measureComposerTypingLatency(
  app: ElectronApplication,
  page: Page,
  windowKey: string,
  keys: number,
  gapMs = 55
): Promise<TypingLatencySummary> {
  const editorLocator = page
    .locator(
      '[data-native-chat-root="true"]:visible [data-native-chat-prompt-editor="true"], [data-native-chat-root="true"]:visible [role="textbox"]'
    )
    .first()
  await editorLocator.click()

  await page.evaluate(() => {
    const candidates = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-native-chat-root="true"] [data-native-chat-prompt-editor="true"], [data-native-chat-root="true"] [role="textbox"]'
      )
    ]
    const editor =
      candidates.find((el) => el.offsetParent !== null && el.getBoundingClientRect().width > 0) ??
      candidates[0]
    if (!editor) {
      throw new Error('No native chat prompt editor available for typing probe')
    }
    const textLengthOf = (): number =>
      editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement
        ? editor.value.length
        : (editor.textContent ?? '').length
    editor.focus()
    const probe: ComposerTypingProbeState = { samples: [], pending: null, cleanup: () => {} }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key.length !== 1) {
        return
      }
      // ast-grep-ignore: test-no-wall-clock -- Measures real keydown-to-composer-render latency against the 16 ms budget.
      const now = performance.now()
      const age = Math.max(0, now - event.timeStamp)
      probe.pending = {
        t: now - age,
        len: textLengthOf()
      }
    }
    const checkCommitted = (): void => {
      const pending = probe.pending
      if (!pending || pending.parsedAt !== undefined) {
        return
      }
      if (textLengthOf() !== pending.len) {
        // ast-grep-ignore: test-no-wall-clock -- Stamps prompt editor DOM commit for composer typing latency breakdown.
        pending.parsedAt = performance.now()
        const captured = pending
        probe.pending = null
        requestAnimationFrame(() => {
          // ast-grep-ignore: test-no-wall-clock -- Stamps post-input animation frame for composer typing budget.
          const drawnAt = performance.now()
          probe.samples.push([drawnAt - captured.t, (captured.parsedAt ?? drawnAt) - captured.t])
        })
      }
    }
    const observer = new MutationObserver(checkCommitted)
    observer.observe(editor, { childList: true, characterData: true, subtree: true })
    editor.addEventListener('keydown', onKeyDown, true)
    editor.addEventListener('input', checkCommitted)
    probe.cleanup = () => {
      observer.disconnect()
      editor.removeEventListener('keydown', onKeyDown, true)
      editor.removeEventListener('input', checkCommitted)
    }
    window.__mwBudgetComposerTyping = probe
  })

  await app.evaluate(
    async ({ BrowserWindow }, params) => {
      const all = BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed())
      let target: Electron.BrowserWindow | null = null
      for (const win of all) {
        const key = await win.webContents
          .executeJavaScript('window.api?.ownership?.windowKey ?? "main"')
          .catch(() => null)
        if (key === params.windowKey) {
          target = win
          break
        }
      }
      if (!target) {
        throw new Error(`No BrowserWindow found for windowKey=${params.windowKey}`)
      }
      const wc = target.webContents
      const letters = 'abcdefghijklmnopqrstuvwxyz'
      const pause = (ms: number): Promise<void> =>
        // ast-grep-ignore: test-no-real-time-wait -- Paces synthetic keystrokes to measure realistic typing cadence.
        new Promise((resolve) => setTimeout(resolve, ms))
      for (let i = 0; i < params.keys; i += 1) {
        const ch = letters[i % letters.length]!
        wc.sendInputEvent({ type: 'keyDown', keyCode: ch })
        wc.sendInputEvent({ type: 'char', keyCode: ch })
        wc.sendInputEvent({ type: 'keyUp', keyCode: ch })
        await pause(params.gapMs)
      }
      await pause(300)
    },
    { windowKey, keys, gapMs }
  )

  const samples = await page.evaluate(() => {
    const probe = window.__mwBudgetComposerTyping
    if (!probe) {
      throw new Error('Composer typing probe was not installed')
    }
    probe.cleanup()
    delete window.__mwBudgetComposerTyping
    return probe.samples
  })
  const drawn = samples.map((entry) => entry[0])
  const parsed = samples.map((entry) => entry[1])
  return {
    count: samples.length,
    p50: percentile(drawn, 0.5),
    p95: percentile(drawn, 0.95),
    p99: percentile(drawn, 0.99),
    max: percentile(drawn, 1),
    echoParsedP95: percentile(parsed, 0.95)
  }
}
