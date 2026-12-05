import { expect, type Page } from '@stablyai/playwright-test'
import { waitForActivePanePtyId } from '../../terminal/input/terminal'
import { splitMarkerEchoCommand } from '../../terminal/input/terminal-marker-echo-command'
import {
  execInTerminal,
  waitForActiveTerminalManager,
  waitForTerminalOutput
} from '../../terminal/layout/terminal-pane-operations'
import { getTerminalContent } from '../../terminal/layout/terminal-pane-identity'
import { waitForPtyShellEcho } from '../../terminal/lifecycle/terminal-pty-readiness'
import { assertTerminalMarkersExactlyOnce } from './multi-window-golden-steps'
import { activateTerminalTabInWorkspace } from './multi-window-pane-move-probes'

export async function ensureTerminalAndTypeMarker(
  page: Page,
  worktreeId: string,
  prefix: string,
  suffix: string
): Promise<{ tabId: string; ptyId: string }> {
  const tabId = await page.evaluate((id) => {
    const store = window.__store!.getState()
    store.setActiveView('terminal')
    store.setActiveWorktree(id)
    const tabs = store.tabsByWorktree[id] ?? []
    if (tabs.length === 0) {
      const created = store.createTab(id)
      store.setActiveTab(created.id)
      return created.id
    }
    const targetId = store.activeTabId ?? tabs[0]!.id
    store.setActiveTab(targetId)
    return targetId
  }, worktreeId)

  await waitForActiveTerminalManager(page, 30_000)
  const ptyId = await waitForActivePanePtyId(page, 30_000)
  await waitForPtyShellEcho(page, ptyId, 20_000)
  await execInTerminal(page, ptyId, splitMarkerEchoCommand(prefix, suffix))
  await waitForTerminalOutput(page, `${prefix}${suffix}`)
  return { tabId, ptyId }
}

export async function assertRestoredTerminal(
  page: Page,
  worktreeId: string,
  expectedTabId: string,
  expectedOutput: string
): Promise<void> {
  await page.evaluate((id) => {
    const store = window.__store!.getState()
    store.setActiveView('terminal')
    store.setActiveWorktree(id, undefined, { providesInitialSurface: true })
  }, worktreeId)

  await expect
    .poll(
      () =>
        page.evaluate(
          ({ id, tabId }) => {
            const tabs = window.__store?.getState().tabsByWorktree[id] ?? []
            return tabs.some((tab) => tab.id === tabId)
          },
          { id: worktreeId, tabId: expectedTabId }
        ),
      {
        timeout: 20_000,
        message: `Restored terminal tab "${expectedTabId}" missing from worktree "${worktreeId}"`
      }
    )
    .toBe(true)

  await activateTerminalTabInWorkspace(page, worktreeId, expectedTabId)
  await waitForActiveTerminalManager(page, 30_000)
  const restoredPtyId = await waitForActivePanePtyId(page, 30_000)
  expect(restoredPtyId).toBeTruthy()
  await waitForTerminalOutput(page, expectedOutput, 30_000, 32_000)
}

export async function assertReadmeDraftInStoreAndEditor(
  page: Page,
  worktreeId: string,
  readmePath: string,
  sentinel: string,
  label: string
): Promise<void> {
  // Visiting the workspace activates its frame-drawn tabs, openFiles, and editorDrafts in Zustand.
  await page.evaluate((id) => {
    window.__store!.getState().setActiveWorktree(id)
  }, worktreeId)

  let readmeFileId: string | null = null
  await expect
    .poll(
      async () => {
        readmeFileId = await page.evaluate(
          ({ id, filePath, expected }) => {
            const state = window.__store?.getState()
            if (!state) {
              return null
            }
            const file = state.openFiles.find(
              (entry) => entry.worktreeId === id && entry.filePath === filePath
            )
            if (!file) {
              return null
            }
            const draft = state.editorDrafts[file.id]
            return typeof draft === 'string' && draft.includes(expected) ? file.id : null
          },
          { id: worktreeId, filePath: readmePath, expected: sentinel }
        )
        return readmeFileId
      },
      { timeout: 20_000, message: `Unsaved README.md draft missing in store (${label})` }
    )
    .not.toBeNull()

  await page.evaluate(
    ({ id, fileId }) => {
      const store = window.__store!.getState()
      store.setActiveWorktree(id)
      store.setActiveFile(fileId, id)
    },
    { id: worktreeId, fileId: readmeFileId! }
  )
  await expect(page.locator('.rich-markdown-editor')).toContainText(sentinel, { timeout: 20_000 })
}

/** Start a slow numbered output stream and confirm it is actively running before a move begins. */
export async function startInFlightTerminalSequence(args: {
  page: Page
  worktreeId: string
  terminalTabId: string
  ptyId: string
  prefix: string
  count?: number
  intervalMs?: number
}): Promise<void> {
  const count = args.count ?? 120
  const intervalMs = args.intervalMs ?? 40
  await activateTerminalTabInWorkspace(args.page, args.worktreeId, args.terminalTabId)
  await waitForActiveTerminalManager(args.page, 30_000)
  expect(await waitForActivePanePtyId(args.page, 30_000)).toBe(args.ptyId)
  const script = [
    `let i=0;const p=${JSON.stringify(args.prefix)},s='-'+'ok';`,
    `const t=setInterval(()=>{if(++i<=${count}){process.stdout.write(p+'-'+String(i).padStart(3,'0')+s+'\\n');}`,
    `else{clearInterval(t);process.stdout.write(p+'-END'+s+'\\n');}},${intervalMs});`
  ].join('')
  await execInTerminal(
    args.page,
    args.ptyId,
    `${JSON.stringify(process.execPath)} -e ${JSON.stringify(script)}`
  )
  await waitForTerminalOutput(args.page, `${args.prefix}-001-ok`, 15_000)
  const beforeMove = await getTerminalContent(args.page, 16_000)
  expect(beforeMove, `Stream "${args.prefix}" finished before move started`).not.toContain(
    `${args.prefix}-END-ok`
  )
}

/** Verify every line 001..count from an in-flight stream arrived exactly once and in order. */
export async function assertInFlightSequenceIntact(args: {
  page: Page
  worktreeId: string
  terminalTabId: string
  prefix: string
  count?: number
  label: string
}): Promise<void> {
  const count = args.count ?? 120
  await activateTerminalTabInWorkspace(args.page, args.worktreeId, args.terminalTabId)
  await waitForActiveTerminalManager(args.page, 30_000)
  await waitForTerminalOutput(args.page, `${args.prefix}-END-ok`, 30_000)
  const content = await getTerminalContent(args.page, 64_000)
  let prevIdx = -1
  for (let i = 1; i <= count; i += 1) {
    const token = `${args.prefix}-${String(i).padStart(3, '0')}-ok`
    const first = content.indexOf(token)
    expect(first, `Missing "${token}" (${args.label})`).not.toBe(-1)
    expect(content.indexOf(token, first + 1), `Duplicated "${token}" (${args.label})`).toBe(-1)
    expect(first, `Out-of-order "${token}" (${args.label})`).toBeGreaterThan(prevIdx)
    prevIdx = first
  }
  const endToken = `${args.prefix}-END-ok`
  const endIdx = content.indexOf(endToken)
  expect(endIdx, `Missing "${endToken}" (${args.label})`).toBeGreaterThan(prevIdx)
  expect(content.indexOf(endToken, endIdx + 1), `Duplicated "${endToken}" (${args.label})`).toBe(-1)
}

/** Assert the exact group count and tab IDs drawn in a window for a workspace (order-preserving per group). */
export async function assertWindowGroupsAndTabs(args: {
  page: Page
  worktreeId: string
  expectedGroups: readonly (readonly string[])[]
  excludedTabIds?: readonly string[]
  label: string
}): Promise<void> {
  await expect
    .poll(
      () =>
        args.page.evaluate(
          ({ ws, expected, excluded }) => {
            const state = window.__store?.getState()
            const groups = state?.groupsByWorktree[ws] ?? []
            if (groups.length !== expected.length) {
              return `expected ${expected.length} group(s), got ${groups.length}`
            }
            const actualOrders = groups.map((g) => g.tabOrder)
            const matched = new Set<number>()
            for (const want of expected) {
              const idx = actualOrders.findIndex(
                (order, i) =>
                  !matched.has(i) &&
                  order.length === want.length &&
                  want.every((id, pos) => order[pos] === id)
              )
              if (idx === -1) {
                return `missing group ${JSON.stringify(want)} in ${JSON.stringify(actualOrders)}`
              }
              matched.add(idx)
            }
            const unifiedIds = new Set(
              (state?.unifiedTabsByWorktree[ws] ?? []).map((tab) => tab.id)
            )
            for (const forbidden of excluded) {
              if (unifiedIds.has(forbidden)) {
                return `unexpected tab ${forbidden} present in window`
              }
            }
            return 'ok'
          },
          {
            ws: args.worktreeId,
            expected: args.expectedGroups,
            excluded: args.excludedTabIds ?? []
          }
        ),
      { timeout: 20_000, message: `Group/tab placement mismatch (${args.label})` }
    )
    .toBe('ok')
}

export async function assertRestoredTerminalMarkersAndEcho(args: {
  page: Page
  worktreeId: string
  expectedTabId: string
  expectedMarkers: readonly string[]
  echoAfterRestore?: { prefix: string; suffix: string }
  label: string
}): Promise<void> {
  await assertRestoredTerminal(
    args.page,
    args.worktreeId,
    args.expectedTabId,
    args.expectedMarkers.at(-1)!
  )
  await assertTerminalMarkersExactlyOnce(args.page, args.expectedMarkers, args.label)
  if (args.echoAfterRestore) {
    const ptyId = await waitForActivePanePtyId(args.page, 30_000)
    await waitForPtyShellEcho(args.page, ptyId, 20_000)
    await execInTerminal(
      args.page,
      ptyId,
      splitMarkerEchoCommand(args.echoAfterRestore.prefix, args.echoAfterRestore.suffix)
    )
    await assertTerminalMarkersExactlyOnce(
      args.page,
      [...args.expectedMarkers, `${args.echoAfterRestore.prefix}${args.echoAfterRestore.suffix}`],
      `${args.label} after post-restore echo`
    )
  }
}
