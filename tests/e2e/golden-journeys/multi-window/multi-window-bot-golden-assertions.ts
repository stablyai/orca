import path from 'node:path'
import { expect, type ElectronApplication, type Page } from '@stablyai/playwright-test'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../../src/shared/window-ownership/window-claims'
import { waitForSessionReady } from '../../desktop/renderer-probes/store'
import {
  execInTerminal,
  waitForTerminalOutput
} from '../../terminal/layout/terminal-pane-operations'
import {
  assertNothingShownTwice,
  findPageByWindowKey,
  type OwnershipSnapshot
} from './multi-window-golden-assertions'
import {
  assertNoDuplicateNotifications,
  clearFocusSpyEvents,
  readFocusSpyEvents
} from './multi-window-bot-golden-spies'

export async function waitForBotWindowPage(
  app: ElectronApplication,
  windowKey: string,
  botId: string,
  timeout = 30_000
): Promise<Page> {
  const page = await findPageByWindowKey(app, windowKey, timeout)
  await page.waitForLoadState('domcontentloaded')
  await waitForSessionReady(page)
  await expect(
    page.locator(`[data-bot-window-sidebar][data-bot-window-bot-id="${botId}"]`)
  ).toBeVisible({ timeout: 25_000 })
  return page
}

/**
 * Verify exclusive ownership, zero duplicate notifications, and exact window placement for the bot,
 * its worker, main's marker row, and any popped-out side chat tab window.
 */
export async function assertBotJourneyInvariants(args: {
  readonly app: ElectronApplication
  readonly mainPage: Page
  readonly expectedWindowCount: number
  readonly botId: string
  readonly botHomeKey: string
  readonly workerId: string
  readonly mainWorktreeId: string
  readonly expectedBotHomeOwner: string
  readonly expectedWorkerOwner: string
  readonly expectedSideTabWindowKey: string | null
  readonly sideUnifiedTabId?: string
  readonly stepLabel: string
}): Promise<OwnershipSnapshot> {
  const ownership = await assertNothingShownTwice(
    args.app,
    args.expectedWindowCount,
    args.stepLabel
  )
  await assertNoDuplicateNotifications(args.app, args.stepLabel)

  const botHomeIdentity = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, args.botHomeKey)
  const workerIdentity = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, args.workerId)
  const mainWsIdentity = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, args.mainWorktreeId)

  expect(
    ownership.ownerByWorkspace[botHomeIdentity] ?? 'main',
    `Bot home owner at step "${args.stepLabel}"`
  ).toBe(args.expectedBotHomeOwner)
  expect(
    ownership.ownerByWorkspace[workerIdentity] ?? 'main',
    `Bot worker owner at step "${args.stepLabel}"`
  ).toBe(args.expectedWorkerOwner)
  expect(
    ownership.ownerByWorkspace[mainWsIdentity] ?? 'main',
    `Main workspace owner at step "${args.stepLabel}"`
  ).toBe('main')

  const homeSplits = ownership.splitByWorkspace?.[botHomeIdentity] ?? []
  if (args.expectedSideTabWindowKey) {
    expect(
      homeSplits.some(
        (entry) =>
          entry.windowKey === args.expectedSideTabWindowKey &&
          (!args.sideUnifiedTabId || entry.tabIds.includes(args.sideUnifiedTabId))
      ),
      `Side chat tab window "${args.expectedSideTabWindowKey}" missing from splitByWorkspace at step "${args.stepLabel}"`
    ).toBe(true)
  } else {
    expect(
      homeSplits,
      `Expected no split tab windows on bot home at step "${args.stepLabel}"`
    ).toHaveLength(0)
  }

  // Main shows the quiet marker row while the bot is popped out, never its expanded chats.
  const markerCheck =
    args.expectedBotHomeOwner !== 'main'
      ? expect(
          args.mainPage.locator(`[data-bot-window-marker="${args.expectedBotHomeOwner}"]`)
        ).toBeVisible({ timeout: 15_000 })
      : expect(args.mainPage.locator('[data-bot-window-marker]')).toHaveCount(0, {
          timeout: 15_000
        })
  await markerCheck

  return ownership
}

/** Run `orca bot chats open <chatId> --bot <botName> --focus --json` from a terminal inside main. */
export async function runOrcaBotChatsOpenFocusInTerminal(args: {
  readonly mainPage: Page
  readonly mainPtyId: string
  readonly userDataDir: string
  readonly botName: string
  readonly chatId: string
  readonly doneMarker: string
}): Promise<void> {
  const cliEntry = path.join(process.cwd(), 'out', 'cli', 'index.js')
  const script = [
    `const cp = require('node:child_process');`,
    `const r = cp.spawnSync(${JSON.stringify(process.execPath)}, [`,
    `  ${JSON.stringify(cliEntry)}, 'bot', 'chats', 'open', ${JSON.stringify(args.chatId)},`,
    `  '--bot', ${JSON.stringify(args.botName)}, '--focus', '--json'`,
    `], { env: { ...process.env, ORCA_USER_DATA_PATH: ${JSON.stringify(args.userDataDir)} }, encoding: 'utf8' });`,
    `if (r.status !== 0) { console.error(r.stderr || r.stdout); process.exit(r.status || 1); }`,
    `console.log(${JSON.stringify(args.doneMarker)});`
  ].join(' ')
  const command = `${JSON.stringify(process.execPath)} -e ${JSON.stringify(script)}`
  await execInTerminal(args.mainPage, args.mainPtyId, command)
  await waitForTerminalOutput(args.mainPage, args.doneMarker, 30_000, 32_000)
}

/** Verify CLI `orca bot chats open --focus` focuses the bot window for Home and the tab window for a popped-out side chat. */
export async function verifyCliBotChatsOpenFocusRouting(args: {
  readonly app: ElectronApplication
  readonly mainPage: Page
  readonly botPage: Page
  readonly mainPtyId: string
  readonly mainWorktreeId: string
  readonly userDataDir: string
  readonly botName: string
  readonly botHomeKey: string
  readonly botWindowKey: string
  readonly sideTabWindowKey: string
  readonly homeSessionId: string
  readonly sideSessionId: string
}): Promise<void> {
  await clearFocusSpyEvents(args.app)
  await runOrcaBotChatsOpenFocusInTerminal({
    mainPage: args.mainPage,
    mainPtyId: args.mainPtyId,
    userDataDir: args.userDataDir,
    botName: args.botName,
    chatId: args.homeSessionId,
    doneMarker: 'CLI_OPEN_HOME_OK'
  })
  await expect
    .poll(() => args.botPage.evaluate(() => window.__store?.getState().activeWorktreeId ?? null), {
      timeout: 20_000,
      message: 'CLI `orca bot chats open --focus` for Home Chat did not activate Home in bot window'
    })
    .toBe(args.botHomeKey)
  const homeFocusEvents = await readFocusSpyEvents(args.app)
  expect(
    homeFocusEvents.some((ev) => ev.kind === 'focusEditorTab' && ev.windowKey === args.botWindowKey)
  ).toBe(true)
  expect(
    homeFocusEvents.some((ev) => ev.kind === 'focusEditorTab' && ev.windowKey === 'main')
  ).toBe(false)
  expect(await args.mainPage.evaluate(() => window.__store?.getState().activeWorktreeId)).toBe(
    args.mainWorktreeId
  )

  await clearFocusSpyEvents(args.app)
  await runOrcaBotChatsOpenFocusInTerminal({
    mainPage: args.mainPage,
    mainPtyId: args.mainPtyId,
    userDataDir: args.userDataDir,
    botName: args.botName,
    chatId: args.sideSessionId,
    doneMarker: 'CLI_OPEN_SIDE_OK'
  })
  await expect
    .poll(
      async () =>
        (await readFocusSpyEvents(args.app)).some(
          (ev) => ev.kind === 'focusEditorTab' && ev.windowKey === args.sideTabWindowKey
        ),
      {
        timeout: 20_000,
        message: `CLI \`orca bot chats open --focus\` did not target tab window "${args.sideTabWindowKey}"`
      }
    )
    .toBe(true)
  const sideFocusEvents = await readFocusSpyEvents(args.app)
  expect(
    sideFocusEvents.some((ev) => ev.kind === 'focusEditorTab' && ev.windowKey === 'main')
  ).toBe(false)
  expect(
    sideFocusEvents.some((ev) => ev.kind === 'focusEditorTab' && ev.windowKey === args.botWindowKey)
  ).toBe(false)
  expect(await args.mainPage.evaluate(() => window.__store?.getState().activeWorktreeId)).toBe(
    args.mainWorktreeId
  )
}

/** Verify Home Chat refuses single-tab pop-out (B7). */
export async function assertHomeChatRefusesTabPopout(
  botPage: Page,
  botHomeKey: string,
  homeUnifiedTabId: string
): Promise<void> {
  const refusal = await botPage.evaluate(
    async ({ homeKey, tabId }) => {
      const response = await window.api.runtime.call({
        method: 'window.claim',
        params: {
          item: { kind: 'tab', hostId: 'local', workspaceKey: homeKey, tabId },
          target: 'new-window',
          cause: 'user',
          select: true
        }
      })
      return response && typeof response === 'object' && 'result' in response
        ? response.result
        : null
    },
    { homeKey: botHomeKey, tabId: homeUnifiedTabId }
  )
  expect(refusal).toMatchObject({ ok: false, code: 'invalid_target' })
}

/** Verify moving a bot back to main shows no moved-back/Reopen toast even after a short settle. */
export async function assertNoMoveBackToast(mainPage: Page): Promise<void> {
  const movedBackToast = mainPage
    .locator('[data-sonner-toast]')
    .filter({ hasText: /moved back|Reopen/i })
  await expect(movedBackToast).toHaveCount(0)
  // ast-grep-ignore: test-no-real-time-wait -- Bounded settle to catch any async moved-back toast after release.
  await new Promise((resolve) => setTimeout(resolve, 400))
  await expect(movedBackToast).toHaveCount(0)
}

/** Verify a returned side chat lands in the bot home's strip behind pinned Home Chat. */
export async function waitForSideChatReturnedBehindHome(
  mainPage: Page,
  botHomeKey: string,
  homeUnifiedTabId: string,
  sideUnifiedTabId: string
): Promise<void> {
  await expect
    .poll(
      () =>
        mainPage.evaluate(
          ({ homeKey, homeId, sideId }) => {
            const groups = window.__store?.getState().groupsByWorktree[homeKey] ?? []
            return groups.some(
              (group) => group.tabOrder[0] === homeId && group.tabOrder.includes(sideId)
            )
          },
          { homeKey: botHomeKey, homeId: homeUnifiedTabId, sideId: sideUnifiedTabId }
        ),
      {
        timeout: 20_000,
        message: 'Side chat did not return to bot home strip behind pinned Home Chat'
      }
    )
    .toBe(true)
}
