// Shared drivers for Hotel E2E: real terminals whose programs report status over OSC 7501 and send
// real orchestration mail with the Orca CLI, and the Hotel's own controls.
import path from 'node:path'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import type { ElectronApplication, Page, TestInfo } from '@stablyai/playwright-test'
import { expect } from '@stablyai/playwright-test'
import { getActiveTabId, getActiveTabType } from '../../desktop/renderer-probes/store'
import { waitForActivePanePtyId } from '../../terminal/input/terminal'
import { execInTerminal, sendToTerminal } from '../../terminal/layout/terminal-pane-operations'
import { openNewTabMenu } from '../../terminal/layout/terminal-tab-menu'
import { normalizeHotelSeating } from '../../../../src/shared/hotel/hotel-seating-state'

export const STATUS_PROGRAM = path.join(
  process.cwd(),
  'tests',
  'e2e',
  'golden-journeys',
  'hotel',
  'fixtures',
  'hotel-status-program.cjs'
)
const VIEWPORT = { width: 1440, height: 900 }
export const HOTEL = '[data-hotel]'

export function evidenceDir(testInfo: TestInfo): string {
  const dir = process.env.HOTEL_EVIDENCE_DIR ?? testInfo.outputDir
  mkdirSync(dir, { recursive: true })
  return dir
}

/** Size the hidden window's content without showing, focusing or activating it. */
export async function sizeHiddenWindow(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }, size) => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.setContentSize(size.width, size.height)
    }
  }, VIEWPORT)
}

export type Agent = { ptyId: string; tabId: string; handle: string; log: string }

function programLog(agent: Pick<Agent, 'log'>): string {
  return existsSync(agent.log) ? readFileSync(agent.log, 'utf8') : ''
}

function countInLog(agent: Agent, marker: string): number {
  return programLog(agent).split(marker).length - 1
}

export async function startAgent(page: Page, log: string, app: string): Promise<Agent> {
  mkdirSync(path.dirname(log), { recursive: true })
  const ptyId = await waitForActivePanePtyId(page)
  const tabId = (await getActiveTabId(page)) ?? ''
  await execInTerminal(
    page,
    ptyId,
    `node ${JSON.stringify(STATUS_PROGRAM)} ${app} ${JSON.stringify(log)}`
  )
  let handle = ''
  await expect
    .poll(
      () => {
        handle = /HOTEL_PROGRAM_READY handle=(\S+)/.exec(programLog({ log }))?.[1] ?? ''
        return handle
      },
      { timeout: 20_000 }
    )
    .not.toBe('')
  return { ptyId, tabId, handle, log }
}

/** Send one program line and wait until the program acknowledges it. */
export async function tell(
  page: Page,
  agent: Agent,
  line: string,
  marker: string,
  timeout = 20_000
): Promise<void> {
  const before = countInLog(agent, marker)
  await sendToTerminal(page, agent.ptyId, `${line}\r`)
  await expect.poll(() => countInLog(agent, marker), { timeout }).toBeGreaterThan(before)
}

export async function mail(
  page: Page,
  from: Agent,
  to: Agent,
  subject: string,
  body: string
): Promise<void> {
  await tell(page, from, `mail ${to.handle} status ${subject} | ${body}`, 'HOTEL_PROGRAM_MAILED')
  const results = programLog(from).match(/HOTEL_PROGRAM_MAILED code=\S+[^\r\n]*/g) ?? []
  expect(results.at(-1) ?? '').toMatch(/^HOTEL_PROGRAM_MAILED code=0/)
}

export async function openHotelFromMenu(page: Page): Promise<void> {
  await openNewTabMenu(page)
  await page.getByRole('menu').getByRole('button', { name: 'Open Hotel' }).click()
  await expect(page.locator(HOTEL)).toBeVisible({ timeout: 15_000 })
  await expect.poll(() => getActiveTabType(page)).toBe('hotel')
}

export function chip(page: Page, label: string) {
  return page.locator(`${HOTEL} [data-hotel-state-chip]`, { hasText: label })
}

export async function selectBySearch(page: Page, text: string): Promise<void> {
  const search = page.getByRole('searchbox', { name: 'Find a resident' })
  await search.fill(text)
  await expect(page.locator(`${HOTEL} [data-hotel-match-count]`)).toHaveText('Matches: 1')
  await search.press('Enter')
  await expect(page.locator(`${HOTEL} [data-hotel-card]`)).toBeVisible()
  await search.fill('')
}

export type HotelMenu = 'Project' | 'Bot' | 'Computer'
const ALL_CHOICE: Record<HotelMenu, string> = {
  Project: 'All projects',
  Bot: 'All bots',
  Computer: 'All computers'
}

/** Opens a Hotel filter menu, which must open inside the Hotel, and returns its listed choices. */
export async function openHotelMenu(page: Page, menu: HotelMenu) {
  await page.locator(HOTEL).getByRole('combobox', { name: menu }).click()
  const list = page.locator(`${HOTEL} [data-hotel-menus]`).getByRole('listbox')
  await expect(list).toBeVisible()
  await hotelMenuSettled(page)
  return list.getByRole('option')
}

/** Waits until the open Hotel menu's keyboard highlight rests on `label`. */
export async function expectHotelMenuHighlight(page: Page, label: string): Promise<void> {
  await expect(
    page.locator(
      `${HOTEL} [data-hotel-menus] [role="option"]:is([data-highlighted], [data-selected="true"])`
    )
  ).toHaveText(label)
}

/** Waits until the open Hotel menu has finished opening, so it is seen as it rests. */
export async function hotelMenuSettled(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const menu = document.querySelector('[data-hotel-menus] [data-slot$="-content"]')
    return menu !== null && menu.getAnimations().every((motion) => motion.playState !== 'running')
  })
}

export async function closeHotelMenu(page: Page): Promise<void> {
  await page.keyboard.press('Escape')
  await expect(page.locator(`${HOTEL} [data-hotel-menus]`).getByRole('listbox')).toHaveCount(0)
}

/** The choices a Hotel filter menu lists, read with it open; it is closed again after. */
export async function hotelMenuChoices(page: Page, menu: HotelMenu): Promise<string[]> {
  const choices = await (await openHotelMenu(page, menu)).allTextContents()
  await closeHotelMenu(page)
  return choices.map((choice) => choice.trim())
}

/** Picks `choice` ('' for all) in a Hotel filter menu; false, with the menu closed, when it is not listed. */
export async function pickHotelMenu(page: Page, menu: HotelMenu, choice: string): Promise<boolean> {
  const label = choice === '' ? ALL_CHOICE[menu] : choice
  await openHotelMenu(page, menu)
  const option = page
    .locator(`${HOTEL} [data-hotel-menus]`)
    .getByRole('option', { name: label, exact: true })
  if ((await option.count()) === 0) {
    await closeHotelMenu(page)
    return false
  }
  await option.click()
  await expect(page.locator(HOTEL).getByRole('combobox', { name: menu })).toHaveText(label)
  return true
}

/** The desks main has persisted for this profile, read back through the same ui.get a restart uses. */
/** Each remembered desk's office position: its project's lane position and its slot there (the
 *  layout places a desk from exactly these). */
export async function storedSeats(page: Page): Promise<Record<string, string>> {
  const raw = await page.evaluate(async () => (await window.api.ui.get()).hotelSeating)
  const { zones, seats } = normalizeHotelSeating(raw)
  return Object.fromEntries(
    Object.entries(seats).map(([key, seat]) => [
      key,
      `${seat.zone}@${zones[seat.zone] ?? 'none'}#${seat.slot}`
    ])
  )
}

/** The Hotel's own resident count, from its toolbar. */
export async function residentCount(page: Page): Promise<number> {
  const text = (await page.locator(`${HOTEL} [data-hotel-count]`).textContent()) ?? ''
  return Number(/(\d+)/.exec(text)?.[1] ?? -1)
}

/** The slice of the CLI's RuntimeClient the host drivers use. */
type HostRpc = { call: <T>(method: string, params: unknown) => Promise<{ result: T }> }

/** A scripted agent on a host: its host terminal handle, its own mail handle, log and process id. */
export type HostAgent = { terminal: string; handle: string; log: string; pid: number }

/** Start the scripted agent in a background terminal on a paired host, in any of its workspaces. */
export async function startHostAgent(
  host: HostRpc,
  worktreeId: string,
  log: string,
  app: string
): Promise<HostAgent> {
  mkdirSync(path.dirname(log), { recursive: true })
  const created = await host.call<{ terminal: { handle: string } }>('terminal.create', {
    worktree: `id:${worktreeId}`,
    command: `node ${JSON.stringify(STATUS_PROGRAM)} ${app} ${JSON.stringify(log)}`,
    keepOpen: true
  })
  let handle = ''
  await expect
    .poll(
      () => {
        handle = /HOTEL_PROGRAM_READY handle=(\S+)/.exec(programLog({ log }))?.[1] ?? ''
        return handle
      },
      { timeout: 60_000 }
    )
    .not.toBe('')
  const pid = Number(/HOTEL_PROGRAM_READY handle=\S+ pid=(\d+)/.exec(programLog({ log }))?.[1] ?? 0)
  return { terminal: created.result.terminal.handle, handle, log, pid }
}

export async function tellHost(
  host: HostRpc,
  agent: HostAgent,
  line: string,
  marker: string
): Promise<void> {
  const count = (): number => programLog(agent).split(marker).length - 1
  const before = count()
  await host.call('terminal.send', { terminal: agent.terminal, text: line, enter: true })
  await expect.poll(count, { timeout: 30_000 }).toBeGreaterThan(before)
}

/** Seeded into a new isolated paired-client profile: the Claude theme offer is already settled there
 *  (declined, never accepted), so it cannot appear before the test can quiet that profile. */
export const HOTEL_CLIENT_PROFILE_SETTINGS = { claudeCodeThemeSyncOffer: 'settled' } as const

/** Decline the Claude theme offer if it is showing (never accept it: that would change CLI settings). */
export async function declineThemeOffer(page: Page): Promise<void> {
  const decline = page.getByRole('button', { name: 'No thanks', exact: true })
  // Clean evidence: no toast and no board hint. A theme offer, even a late one, is declined; any other
  // toast times out on its own. Nothing is ever accepted.
  await expect
    .poll(
      async () => {
        let clickError: string[] = []
        if (await decline.isVisible().catch(() => false)) {
          await decline.click({ timeout: 5000 }).catch((error: unknown) => {
            clickError = [`No thanks click failed: ${String(error).slice(0, 300)}`]
          })
        }
        return [
          ...(await page.locator('[data-sonner-toast]:visible').allInnerTexts()),
          ...clickError
        ]
      },
      { timeout: 20_000 }
    )
    .toEqual([])
  await expect(page.getByText('Workspace board moved to the bottom bar')).toBeHidden()
}

/**
 * Keep onboarding out of evidence screenshots using only this isolated profile: the Claude theme
 * offer is marked settled (declined, never accepted, so no CLI settings change), the board hint is
 * marked seen in this profile's renderer storage, and the side panels that hold the other nudges
 * are closed in this window.
 */
export async function quietIsolatedProfile(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const settings = await window.api.settings.set({ claudeCodeThemeSyncOffer: 'settled' })
    window.__store!.setState({ settings })
    window.localStorage.setItem('orca.workspaceBoardMovedHintSeen.v1', 'true')
  })
  await showHotelAlone(page, true)
}

/** Close (or reopen) the side panels of this isolated window, so the Hotel has the tab's width. */
export async function showHotelAlone(page: Page, alone: boolean): Promise<void> {
  await page.evaluate((open) => {
    const state = window.__store!.getState()
    state.setSidebarOpen(open)
    state.setRightSidebarOpen(open)
  }, !alone)
}

/** Every computer's mail stream is live: the Hotel names none as connecting or unobservable. Mail
 *  stored before a stream is live is history and never shown, so traffic waits for this. */
export async function mailLiveEverywhere(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          () => document.querySelector('[data-hotel] [data-hotel-sources]')?.textContent ?? ''
        ),
      { timeout: 60_000 }
    )
    .not.toMatch(/Mail on|does not share its mail/)
}
