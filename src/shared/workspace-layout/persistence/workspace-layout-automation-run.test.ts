import { expect, it } from 'vitest'
import { asLoaded, build, testContext, WS } from '../commands/workspace-layout-command.test-fixture'
import { serverLayoutForDesktop } from '../published-layout/server-layout-ids'
import { workspaceLayoutModelFromPublished } from '../published-layout/workspace-layout-from-published'
import { publishWorkspaceLayout } from '../published-layout/workspace-layout-published'
import type { AutomationRunMark } from '../tab-groups/tab-types'
import { tabSchema } from '../../workspace-session/workspace-session-tab-schemas'
import { LayoutApplyParams } from '../../rpc-contract/workspace-layout/workspace-layout-params'
import { loadWorkspaceLayoutWithoutReport } from './workspace-layout-load'
import { nameBasedLoadContext } from './workspace-layout-minted-ids'
import { saveWorkspaceLayout } from './workspace-layout-save'

it('keeps the pane an automation run started across a restart and on a paired computer', () => {
  const context = testContext()
  const opened = build(context, [
    { type: 'createTerminalTab', workspace: WS },
    { type: 'openAgentSessionTab', workspace: WS, sessionId: 'chat', agent: 'claude' }
  ])
  const [terminal, chat] = opened.results.map((result) => result.tabId!)
  const mark = (tabId: string, automationRun: AutomationRunMark) =>
    ({ type: 'setTabProps', workspace: WS, tabId, automationRun }) as const
  const expected: AutomationRunMark[] = [{ pane: 'leaf' }, { pane: 'chat', over: true }]
  const { model } = build(
    context,
    [mark(terminal!, expected[0]!), mark(chat!, expected[1]!)],
    opened.model
  )
  const marks = (session: ReturnType<typeof saveWorkspaceLayout>) =>
    session.unifiedTabs![WS]!.map((tab) => tabSchema.parse(tab).automationRun)

  const saved = saveWorkspaceLayout(asLoaded(model))
  expect(marks(saved)).toEqual(expected)
  const reloaded = loadWorkspaceLayoutWithoutReport('local', saved, nameBasedLoadContext())
  expect(marks(saveWorkspaceLayout(reloaded))).toEqual(expected)

  const frame = JSON.parse(JSON.stringify(publishWorkspaceLayout(model.workspaces[WS]!, 'local')))
  const paired = serverLayoutForDesktop(frame, 'server', () => false)
  const mirrored = workspaceLayoutModelFromPublished('runtime:server', { [WS]: paired })
  expect(marks(saveWorkspaceLayout(asLoaded(mirrored)))).toEqual(expected)
})

it('lets a client clear the mark, never set it', () => {
  const sent = (automationRun: unknown) =>
    LayoutApplyParams.safeParse({
      command: { type: 'setTabProps', workspace: WS, tabId: 'tab', automationRun }
    }).success
  expect(sent(null)).toBe(true)
  expect(sent({ pane: 'leaf', over: true })).toBe(false)

  const context = testContext()
  const opened = build(context, [{ type: 'createTerminalTab', workspace: WS }])
  const tabId = opened.results[0]!.tabId!
  const set = { type: 'setTabProps', workspace: WS, tabId } as const
  const { model } = build(
    context,
    [
      { ...set, automationRun: { pane: 'leaf', over: true } },
      { ...set, automationRun: null }
    ],
    opened.model
  )
  expect(saveWorkspaceLayout(asLoaded(model)).unifiedTabs![WS]![0]).not.toHaveProperty(
    'automationRun'
  )
})
