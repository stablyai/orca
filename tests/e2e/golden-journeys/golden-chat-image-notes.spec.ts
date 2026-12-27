import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type Page } from '@stablyai/playwright-test'
import {
  attachRepoAndOpenTerminal,
  createRestartSession
} from '../desktop/electron-fixtures/orca-restart'
import {
  ensureTerminalVisible,
  waitForActiveWorktree,
  waitForSessionReady
} from '../desktop/renderer-probes/store'
import { cleanupTestRepository } from '../global-teardown'
import { createSeededTestRepo } from '../workspaces/repository-fixtures/seeded-test-repo'
import { installClaudeStubForGolden } from './multi-window/multi-window-bot-golden-setup'

const SLOW = { timeout: 30_000 }

async function openClaudeChat(page: Page, wrapperPath: string) {
  await page.evaluate(async (claude) => {
    await window.__store?.getState().updateSettings({
      nativeChatProviders: { claude: true, codex: true },
      defaultTuiAgent: 'claude',
      claudeCodeThemeSyncOffer: 'settled',
      agentCmdOverrides: { claude }
    })
  }, wrapperPath)
  await page.getByRole('button', { name: 'New tab', exact: true }).last().click({ force: true })
  const claudeItem = page.getByRole('menuitem', { name: /^Claude(?:\s|$)/i }).first()
  await expect(claudeItem).toBeVisible(SLOW)
  await claudeItem.click({ force: true })
  const chat = page.locator('[data-native-chat-root="true"]').last()
  await expect(chat.getByRole('textbox')).toBeVisible(SLOW)
  return chat
}

/** Pastes a drawn picture through a real paste event, without touching the system clipboard. */
async function pastePicture(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(1200, 760)
    const context = canvas.getContext('2d')!
    context.fillStyle = '#dbeafe'
    context.fillRect(0, 0, 1200, 760)
    const blob = await canvas.convertToBlob({ type: 'image/png' })
    const clipboardData = new DataTransfer()
    clipboardData.items.add(new File([blob], 'image.png', { type: 'image/png' }))
    document.activeElement!.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })
    )
  })
}

test('@golden half-typed image notes survive every way out of a note and reach the message', async (// oxlint-disable-next-line no-empty-pattern -- owns its app launch through a restart session
{}, testInfo) => {
  test.setTimeout(180_000)
  const repoPath = createSeededTestRepo({ publishPath: false })
  const stubRoot = mkdtempSync(path.join(os.tmpdir(), 'orca-image-notes-e2e-'))
  const stub = installClaudeStubForGolden(stubRoot)
  const session = createRestartSession(testInfo, {
    PATH: `${stub.binDir}${path.delimiter}${process.env.PATH ?? ''}`
  })
  let app: Awaited<ReturnType<typeof session.launch>>['app'] | undefined
  try {
    const launched = await session.launch()
    app = launched.app
    const { page } = launched
    await waitForSessionReady(page)
    await attachRepoAndOpenTerminal(page, repoPath)
    await waitForActiveWorktree(page)
    await ensureTerminalVisible(page)
    const chat = await openClaudeChat(page, stub.wrapperPath)
    const messageBox = chat.getByRole('textbox')
    await messageBox.click()
    await pastePicture(page)
    await chat.getByRole('button', { name: /View image/ }).click(SLOW)

    const viewer = page.getByRole('dialog')
    await viewer.getByRole('button', { name: 'Annotate', exact: true }).click(SLOW)
    const picture = viewer.locator('[data-native-chat-note-layer]')
    const newNote = viewer.getByRole('textbox', { name: 'New note' })
    const row = (number: number, text: string) =>
      viewer.getByRole('button', { name: `Edit note ${number}: ${text}`, exact: true })
    const pin = async (x: number, y: number): Promise<void> => {
      const box = (await picture.boundingBox())!
      await picture.click({ position: { x: box.width * x, y: box.height * y } })
      await expect(newNote).toBeFocused()
      await expect(newNote).toHaveValue('')
    }

    await pin(0.2, 0.2)
    await page.keyboard.type('First')

    // A new spot.
    await pin(0.4, 0.2)
    await expect(row(1, 'First')).toBeVisible()
    await page.keyboard.type('Second')

    // Another note's pin.
    await picture.getByRole('button', { name: 'Note 1: First', exact: true }).click()
    await expect(row(2, 'Second')).toBeVisible()
    await expect(viewer.getByRole('textbox', { name: 'Note 1' })).toHaveValue('First')
    await page.keyboard.type(' changed')

    // The saved note's X.
    await viewer.getByRole('button', { name: 'Close editor', exact: true }).click()
    await expect(row(1, 'First changed')).toBeVisible()

    // Esc closes only the note.
    await pin(0.6, 0.2)
    await page.keyboard.type('Third')
    await page.keyboard.press('Escape')
    await expect(row(3, 'Third')).toBeVisible()
    await expect(newNote).toBeHidden()

    // Done puts every note in the message, the open one too.
    await pin(0.2, 0.4)
    await page.keyboard.type('Fourth')
    await viewer.getByRole('button', { name: 'Done', exact: true }).click()
    await expect(viewer).toBeHidden(SLOW)
    for (const line of ['1. First changed', '2. Second', '3. Third', '4. Fourth']) {
      await expect(messageBox).toContainText(line)
    }
  } finally {
    await session.dispose(app)
    cleanupTestRepository(repoPath)
    rmSync(stubRoot, { recursive: true, force: true })
  }
})
