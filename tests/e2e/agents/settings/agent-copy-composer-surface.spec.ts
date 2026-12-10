// An agent copy picked under "Runs as" in the new-workspace composer opens on its own Chat or CLI.
import { expect } from '@stablyai/playwright-test'
import { test } from '../../desktop/electron-fixtures/orca-app'
import { getGoldenStubAgentLaunchEnv } from '../../golden-journeys/golden-stub-agent'
import { waitForActiveWorktree, waitForSessionReady } from '../../desktop/renderer-probes/store'

// The fixture's stub `claude` makes Claude a detected agent, so the composer offers it and its copy.
test.use({ launchEnv: getGoldenStubAgentLaunchEnv() })

async function openComposerWithCopy(
  page: Parameters<Parameters<typeof test>[2]>[0]['orcaPage'],
  base: 'chat' | 'terminal',
  extraCopies: { id: string; name: string; agent: 'claude'; chat: boolean }[] = []
) {
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await page.evaluate(
    async ([surface, extra]) => {
      await window.__store?.getState().updateSettings({
        agentDefaultSurface: surface,
        defaultTuiAgent: 'claude',
        // The copy saves the other surface than its base agent.
        agentCopies: [
          { id: 'claude.copy', name: 'Claude Copy', agent: 'claude', chat: surface !== 'chat' },
          ...extra
        ]
      })
      window.__store?.getState().openModal('new-workspace-composer')
    },
    [base, extraCopies] as const
  )
  const dialog = page.getByRole('dialog')
  const runsAs = dialog.getByRole('radiogroup', { name: 'Runs as' })
  await expect(runsAs).toBeVisible({ timeout: 20_000 })
  return { runsAs, trigger: dialog.getByRole('button', { name: /^Select agent, Claude/ }) }
}

test('a CLI copy of a Chat agent shows CLI once picked, and Chat again for the agent', async ({
  orcaPage: page
}) => {
  const { runsAs, trigger } = await openComposerWithCopy(page, 'chat')
  await expect(trigger).toHaveAccessibleName(/, Chat$/, { timeout: 20_000 })

  await runsAs.getByRole('radio', { name: 'Claude Copy' }).click({ force: true })
  await expect(trigger).toHaveAccessibleName(/, Terminal$/)

  // A model click, then Enter on a searched model, keep the copy's CLI; the picker's draft was
  // seeded with the base agent's Chat.
  await trigger.click({ force: true })
  const haiku = page.getByRole('option', { name: 'Haiku', exact: true })
  // The model rows follow the catalog load, which can trail the menu on a busy runner.
  await expect(haiku).toBeVisible({ timeout: 60_000 })
  await haiku.click({ force: true })
  // The open menu hides the dialog; close it to read the field.
  await page.keyboard.press('Escape')
  await expect(trigger).toHaveAccessibleName(/, Terminal$/)
  await trigger.click({ force: true })
  await page.keyboard.type('Sonnet')
  await page.keyboard.press('Enter')
  await expect(trigger).toHaveAccessibleName(/, Terminal$/)
  // Enter with no search opens the current model where the field shows.
  await trigger.click({ force: true })
  await page.keyboard.press('Enter')
  await expect(trigger).toHaveAccessibleName(/, Terminal$/)

  // Chat named in the picker wins, and a later model change keeps it.
  await trigger.click({ force: true })
  await page
    .getByRole('radiogroup', { name: 'Open in' })
    .getByRole('radio', { name: 'Chat' })
    .click({ force: true })
  await expect(trigger).toHaveAccessibleName(/, Chat$/)
  await trigger.click({ force: true })
  await haiku.click({ force: true })
  await page.keyboard.press('Escape')
  await expect(trigger).toHaveAccessibleName(/, Chat$/)

  await runsAs.getByRole('radio', { name: 'Claude', exact: true }).click({ force: true })
  await expect(trigger).toHaveAccessibleName(/, Chat$/)
})

test('a picked copy deleted later keeps Create off until the agent is picked', async ({
  orcaPage: page
}) => {
  const { runsAs, trigger } = await openComposerWithCopy(page, 'chat')
  await expect(trigger).toBeVisible({ timeout: 20_000 })
  await runsAs.getByRole('radio', { name: 'Claude Copy' }).click({ force: true })
  const create = page
    .getByRole('dialog')
    .getByRole('button', { name: /^Create (worktree|workspace)$/ })
  await expect(create).toBeEnabled({ timeout: 20_000 })

  // The only copy goes away while it is picked.
  await page.evaluate(async () => {
    await window.__store?.getState().updateSettings({ agentCopies: [] })
  })
  await expect(create).toBeDisabled()
  await expect(runsAs).toBeVisible()

  await runsAs.getByRole('radio', { name: 'Claude', exact: true }).click({ force: true })
  await expect(create).toBeEnabled()
})

test('a Chat copy of a CLI agent shows Chat once picked', async ({ orcaPage: page }) => {
  const { runsAs, trigger } = await openComposerWithCopy(page, 'terminal')
  await expect(trigger).toHaveAccessibleName(/, Terminal$/, { timeout: 20_000 })

  await runsAs.getByRole('radio', { name: 'Claude Copy' }).click({ force: true })
  await expect(trigger).toHaveAccessibleName(/, Chat$/)
})

test('a surface named for one copy does not carry over to another copy', async ({
  orcaPage: page
}) => {
  // A second CLI copy beside the first.
  const { runsAs, trigger } = await openComposerWithCopy(page, 'chat', [
    { id: 'claude.other', name: 'Claude Other', agent: 'claude', chat: false }
  ])
  // The field reads the agent's Chat once its setup has loaded and the picker can open.
  await expect(trigger).toHaveAccessibleName(/, Chat$/, { timeout: 20_000 })
  await runsAs.getByRole('radio', { name: 'Claude Copy' }).click({ force: true })
  await expect(trigger).toHaveAccessibleName(/, Terminal$/)
  await trigger.click({ force: true })
  await page
    .getByRole('radiogroup', { name: 'Open in' })
    .getByRole('radio', { name: 'Chat' })
    .click({ force: true })
  await expect(trigger).toHaveAccessibleName(/, Chat$/)

  await runsAs.getByRole('radio', { name: 'Claude Other' }).click({ force: true })
  await expect(trigger).toHaveAccessibleName(/, Terminal$/)
})
