import { expect, test, type Locator, type Page, type TestInfo } from '@stablyai/playwright-test'
import {
  attachRepoAndOpenTerminal,
  createRestartSession
} from '../../desktop/electron-fixtures/orca-restart'
import {
  ensureTerminalVisible,
  waitForActiveWorktree,
  waitForSessionReady
} from '../../desktop/renderer-probes/store'
import { createTerminalTabFromMenu, SORTABLE_TAB } from '../../terminal/layout/terminal-tab-menu'
import { createSeededTestRepo } from '../../workspaces/repository-fixtures/seeded-test-repo'
import { cleanupTestRepository } from '../../global-teardown'

/** The strip as drawn: `[Name]` for a label, `[Name]+` for a collapsed one, a letter per tab. */
async function readStrip(page: Page, names: Record<string, string>): Promise<string> {
  return page.evaluate((letters) => {
    const scroller = [...document.querySelectorAll('[data-tab-strip-scroller]')].find(
      (el) => el.getClientRects().length > 0
    )
    return [...(scroller?.children ?? [])]
      .flatMap((el) => {
        if (el instanceof HTMLElement && el.dataset.tabFolderLabel) {
          const name = el.querySelector('span.truncate')?.textContent
          return [`[${name}]${el.getAttribute('aria-expanded') === 'false' ? '+' : ''}`]
        }
        const slot = el instanceof HTMLElement ? el.dataset.tabStripSlot : undefined
        return slot ? [letters[slot] ?? '?'] : []
      })
      .join(' ')
  }, names)
}

async function dragTo(page: Page, from: Locator, to: Locator, at: number): Promise<void> {
  const a = (await from.boundingBox())!
  const b = (await to.boundingBox())!
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
  await page.mouse.down()
  const endX = b.x + b.width * at
  const y = b.y + b.height / 2
  await page.mouse.move(endX, y, { steps: 12 })
}

async function drop(page: Page): Promise<void> {
  await page.mouse.up()
  // dnd-kit swallows clicks for 50ms after a drop.
  // ast-grep-ignore: test-no-real-time-wait -- The library exposes nothing to wait on for the end of that window.
  await page.waitForTimeout(100)
}

type Strip = {
  page: Page
  names: Record<string, string>
  tab: (letter: string) => Locator
  label: (name: string) => Locator
  expectStrip: (drawn: string) => Promise<void>
  newGroup: (letter: string, name: string) => Promise<void>
  addToGroup: (letter: string, name: string) => Promise<void>
  /** Presses a chord through Electron, whose main process claims window shortcuts first. */
  chord: (keyCode: string, modifiers: ('meta' | 'control' | 'alt' | 'shift')[]) => Promise<void>
  restart: () => Promise<void>
}

/** Runs against five terminal tabs, a to e, in a throwaway profile. */
async function withStrip(testInfo: TestInfo, run: (strip: Strip) => Promise<void>): Promise<void> {
  // Launches the app, opens five terminals, and one test relaunches it.
  test.setTimeout(120_000)
  const repoPath = createSeededTestRepo({ publishPath: false })
  const session = createRestartSession(testInfo)
  let app: Awaited<ReturnType<typeof session.launch>>['app'] | undefined
  const open = async (): Promise<Page> => {
    const launched = await session.launch()
    app = launched.app
    launched.page.setDefaultTimeout(10_000)
    await waitForSessionReady(launched.page)
    return launched.page
  }
  try {
    const page = await open()
    await attachRepoAndOpenTerminal(page, repoPath)
    await waitForActiveWorktree(page)
    await ensureTerminalVisible(page)
    for (let count = 0; count < 4; count++) {
      await createTerminalTabFromMenu(page)
    }
    const ids = await page
      .locator(`${SORTABLE_TAB}:visible`)
      .evaluateAll((tabs) => tabs.map((tab) => tab.getAttribute('data-tab-id')!))
    const strip: Strip = {
      page,
      names: Object.fromEntries(ids.map((id, index) => [id, 'abcde'[index]!])),
      tab: (letter) =>
        strip.page.locator(
          `${SORTABLE_TAB}[data-tab-id="${ids['abcde'.indexOf(letter)]}"]:visible`
        ),
      label: (name) =>
        strip.page.locator('button[data-tab-folder-label]:visible', { hasText: name }),
      expectStrip: (drawn) =>
        expect.poll(() => readStrip(strip.page, strip.names), { timeout: 10_000 }).toBe(drawn),
      newGroup: async (letter, name) => {
        await strip.tab(letter).click({ button: 'right' })
        await strip.page.getByRole('menuitem', { name: 'Add Tab to New Group' }).click()
        await strip.page.getByRole('textbox', { name: 'Group name' }).fill(name)
        await strip.page.keyboard.press('Enter')
        await expect(strip.label(name)).toBeVisible()
      },
      addToGroup: async (letter, name) => {
        await strip.tab(letter).click({ button: 'right' })
        await strip.page.getByRole('menuitem', { name: 'Add Tab to Group' }).hover()
        await strip.page.getByRole('menuitem', { name, exact: true }).click()
      },
      chord: async (keyCode, modifiers) => {
        await app!.evaluate(
          ({ BrowserWindow }, input) => {
            const { webContents } = BrowserWindow.getAllWindows()[0]!
            webContents.sendInputEvent({ type: 'keyDown', ...input })
            webContents.sendInputEvent({ type: 'keyUp', ...input })
          },
          { keyCode, modifiers }
        )
      },
      restart: async () => {
        await session.close(app!)
        app = undefined
        strip.page = await open()
        await waitForActiveWorktree(strip.page)
      }
    }
    await strip.expectStrip('a b c d e')
    await strip.newGroup('b', 'Build')
    await strip.addToGroup('c', 'Build')
    await strip.newGroup('e', 'Docs')
    await strip.expectStrip('a [Build] b c d [Docs] e')
    await run(strip)
  } finally {
    await session.dispose(app)
    cleanupTestRepository(repoPath)
  }
}

test('collapses a group and skips its hidden tabs', async (// oxlint-disable-next-line no-empty-pattern -- Owns its app launches.
{}, testInfo) => {
  await withStrip(testInfo, async (strip) => {
    const { page, tab, label, expectStrip } = strip
    // The active tab stays until another is picked.
    await tab('c').click()
    await label('Build').click()
    await expectStrip('a [Build]+ c d [Docs] e')
    await tab('d').click()
    await expectStrip('a [Build]+ d [Docs] e')

    // The keyboard reaches the hidden tabs through the label's menu.
    await label('Build').focus()
    await page.keyboard.press('ArrowDown')
    await expect(page.getByRole('menuitem', { name: 'Expand' })).toBeVisible()
    await page.keyboard.press('Home')
    await page.keyboard.press('Enter')
    await expectStrip('a [Build]+ b d [Docs] e')
    await tab('d').click()
    await expectStrip('a [Build]+ d [Docs] e')

    const digit = process.platform === 'darwin' ? 'control' : 'alt'
    const mod = process.platform === 'darwin' ? 'meta' : 'control'
    await strip.chord('1', [digit])
    await expect(tab('a')).toHaveAttribute('data-active', 'true')
    await strip.chord('2', [digit])
    await expect(tab('d')).toHaveAttribute('data-active', 'true')
    await strip.chord('[', [mod, 'shift'])
    await expect(tab('a')).toHaveAttribute('data-active', 'true')

    await label('Build').click()
    await tab('b').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Remove Tab from Group' }).click()
    await label('Docs').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Ungroup' }).click()
    await expect(label('Docs')).toHaveCount(0)
  })
})

test('drags tabs in and out of groups, and whole groups', async (// oxlint-disable-next-line no-empty-pattern -- Owns its app launches.
{}, testInfo) => {
  await withStrip(testInfo, async (strip) => {
    const { page, tab, label, expectStrip } = strip
    await tab('d').click()
    await label('Build').click()
    await expectStrip('a [Build]+ d [Docs] e')
    await dragTo(page, tab('a'), label('Build'), 0.5)
    await drop(page)
    await expectStrip('[Build]+ d [Docs] e')
    await label('Build').click()
    await expectStrip('[Build] b c a d [Docs] e')

    await dragTo(page, tab('b'), tab('d'), 0.8)
    await drop(page)
    await expectStrip('[Build] c a d b [Docs] e')

    await dragTo(page, label('Build'), tab('b'), 0.8)
    await drop(page)
    await expectStrip('d b [Build] c a [Docs] e')
    await dragTo(page, label('Docs'), tab('d'), 0.2)
    await drop(page)
    await expectStrip('[Docs] e d b [Build] c a')
  })
})

test('keeps groups over a restart and closes one whole', async (// oxlint-disable-next-line no-empty-pattern -- Owns its app launches.
{}, testInfo) => {
  await withStrip(testInfo, async (strip) => {
    const { label, tab, expectStrip } = strip
    await label('Docs').click({ button: 'right' })
    await strip.page.getByRole('menuitem', { name: 'Orange' }).click()
    await strip.page.keyboard.press('Escape')
    const color = () =>
      label('Docs').evaluate((el) => getComputedStyle(el).getPropertyValue('--tab-folder-color'))
    await expect.poll(color).toBe('#f97316')
    await tab('d').click()
    await label('Docs').click()
    await label('Build').click()
    await expectStrip('a [Build]+ d [Docs]+')
    // A new tab opens in no group.
    strip.names[await createTerminalTabFromMenu(strip.page)] = 'f'
    await expect.poll(() => readStrip(strip.page, strip.names)).toContain('f')
    const saved = await readStrip(strip.page, strip.names)

    await strip.restart()
    await expectStrip(saved)
    expect(await color()).toBe('#f97316')

    await label('Build').click({ button: 'right' })
    await strip.page.getByRole('menuitem', { name: 'Close Group' }).click()
    await strip.page.getByRole('button', { name: 'Close tabs' }).click()
    await expectStrip(saved.replace('[Build]+ ', ''))
  })
})
