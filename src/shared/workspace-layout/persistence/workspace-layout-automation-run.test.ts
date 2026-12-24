import { expect, it } from 'vitest'
import { asLoaded, build, testContext, WS } from '../commands/workspace-layout-command.test-fixture'
import { serverLayoutForDesktop } from '../published-layout/server-layout-ids'
import { workspaceLayoutModelFromPublished } from '../published-layout/workspace-layout-from-published'
import { publishWorkspaceLayout } from '../published-layout/workspace-layout-published'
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
  const mark = (tabId: string, automationRunPane: string) =>
    ({ type: 'setTabProps', workspace: WS, tabId, automationRunPane }) as const
  const { model } = build(context, [mark(terminal!, 'leaf'), mark(chat!, 'chat')], opened.model)
  const marks = (session: ReturnType<typeof saveWorkspaceLayout>) =>
    session.unifiedTabs![WS]!.map((tab) => tabSchema.parse(tab).automationRunPane)

  const saved = saveWorkspaceLayout(asLoaded(model))
  expect(marks(saved)).toEqual(['leaf', 'chat'])
  const reloaded = loadWorkspaceLayoutWithoutReport('local', saved, nameBasedLoadContext())
  expect(marks(saveWorkspaceLayout(reloaded))).toEqual(['leaf', 'chat'])

  const frame = JSON.parse(JSON.stringify(publishWorkspaceLayout(model.workspaces[WS]!, 'local')))
  const paired = serverLayoutForDesktop(frame, 'server', () => false)
  const mirrored = workspaceLayoutModelFromPublished('runtime:server', { [WS]: paired })
  expect(marks(saveWorkspaceLayout(asLoaded(mirrored)))).toEqual(['leaf', 'chat'])
})

it('ignores the mark when a client sends it', () => {
  const command = { type: 'setTabProps', workspace: WS, tabId: 'tab', automationRunPane: 'leaf' }
  expect(LayoutApplyParams.parse({ command }).command).not.toHaveProperty('automationRunPane')
})
