import { join } from 'node:path'
import { quotePosixShell } from '../../../src/shared/shell/launch/shell-argument-quoting'
import { test } from '../desktop/electron-fixtures/orca-app'
import { expect } from '@stablyai/playwright-test'
import {
  configureGoldenStubAgent,
  getGoldenStubAgentLaunchEnv,
  launchGoldenStubAgentFromNewTab
} from './golden-stub-agent'
import {
  ensureTerminalVisible,
  waitForActiveWorktree,
  waitForSessionReady
} from '../desktop/renderer-probes/store'
import { focusActiveTerminalInput } from '../terminal/input/terminal'
import { getTerminalContent } from '../terminal/layout/terminal-pane-identity'

test.use({ launchEnv: getGoldenStubAgentLaunchEnv() })

test('launches an agent TUI with a live multiline composer', async ({ orcaPage }) => {
  await waitForSessionReady(orcaPage)
  await waitForActiveWorktree(orcaPage)
  await ensureTerminalVisible(orcaPage)
  await configureGoldenStubAgent(orcaPage)
  await launchGoldenStubAgentFromNewTab(orcaPage)

  const activeTab = orcaPage.locator('[data-testid="sortable-tab"][data-active="true"]')
  await expect(activeTab).toHaveAttribute('data-tab-title', /Codex|Golden Stub Agent/i)

  await focusActiveTerminalInput(orcaPage)
  await orcaPage.keyboard.type('hello from e2e')
  await orcaPage.keyboard.press('Shift+Enter')
  await orcaPage.keyboard.type('second line')

  await expect
    .poll(() => getTerminalContent(orcaPage), { timeout: 10_000 })
    .toContain('> hello from e2e\r\n  second line')
  expect(await getTerminalContent(orcaPage)).not.toContain('GOLDEN_STUB_AGENT_SUBMITTED')
})

if (process.platform !== 'win32') {
  test('launches Polytoken from the picker with a configured executable', async ({ orcaPage }) => {
    await orcaPage.setViewportSize({ width: 1440, height: 900 })
    await waitForSessionReady(orcaPage)
    await waitForActiveWorktree(orcaPage)
    await ensureTerminalVisible(orcaPage)
    const executable = join(
      process.cwd(),
      'tests',
      'e2e',
      'fixtures',
      'polytoken-override',
      'polytoken-dev'
    )
    await orcaPage.evaluate(async (command) => {
      await window.__store?.getState().updateSettings({
        defaultTuiAgent: 'polytoken',
        agentCmdOverrides: { polytoken: command }
      })
    }, quotePosixShell(executable))
    await launchGoldenStubAgentFromNewTab(orcaPage, /^Polytoken(?:\s|$)/i)
    const tab = orcaPage.locator('[data-testid="sortable-tab"][data-active="true"]')
    await expect(tab).toBeVisible()
    await expect(tab).toHaveAttribute('data-tab-title', /Polytoken Override/)
    expect(await getTerminalContent(orcaPage)).toContain('POLYTOKEN_OVERRIDE_NEW')
  })
}
