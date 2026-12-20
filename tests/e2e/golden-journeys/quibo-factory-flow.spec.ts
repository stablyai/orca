import { expect } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import { waitForActiveWorktree, waitForSessionReady } from '../desktop/renderer-probes/store'

// Why fixture mode: sample data only; no DB, hub, terminal host, transcript or Keychain read.
test.use({ orcaAppExtraEnv: { QUIBO_FIXTURE_MODE: '1' } })

test('sample factory flow: Board, Ticket page, Needs you reply, Org, More @golden', async ({
  orcaPage
}) => {
  await waitForSessionReady(orcaPage)
  await waitForActiveWorktree(orcaPage)
  await orcaPage.getByRole('button', { name: 'Factory', exact: true }).click()
  const factory = orcaPage
    .getByRole('main')
    .filter({ has: orcaPage.getByRole('button', { name: 'Close Factory' }) })
  const openTab = (name: string | RegExp): Promise<void> =>
    factory.getByRole('tab', { name, exact: true }).click()

  await test.step('Board shows the sample tickets', async () => {
    await expect(factory.getByText('Add dark mode to the settings page')).toBeVisible({
      timeout: 60_000
    })
  })

  await test.step('A card opens the Ticket page and Back returns', async () => {
    await factory.getByText('Export reports as CSV').click()
    await expect(factory.getByText('Sample ticket: export reports as csv.')).toBeVisible()
    await expect(factory.getByText('Sample data', { exact: true }).first()).toBeVisible()
    await factory.getByRole('button', { name: 'Back', exact: true }).click()
    await expect(factory.getByText('Add dark mode to the settings page')).toBeVisible()
  })

  await test.step('Workers cannot reach a pane that does not exist', async () => {
    await openTab('Workers')
    await expect(factory.getByText('Architect', { exact: true }).first()).toBeVisible()
    await factory.getByRole('button', { name: 'Go to pane' }).first().click()
    await expect(
      factory.getByText('Fixture mode: there is no real pane behind this agent')
    ).toBeVisible()
  })

  await test.step('Needs you keeps a reply the sample data refuses', async () => {
    await openTab(/^Needs you/)
    await expect(factory.getByText('How long should old uploads be kept?').first()).toBeVisible()
    await factory.getByRole('button', { name: 'Open thread' }).first().click()
    const reply = factory.getByRole('textbox', { name: "Reply to architect's message" })
    await reply.fill('Keep them for 30 days.')
    await factory.getByRole('button', { name: 'Send reply' }).click()
    await expect(factory.getByText('This is a sample message. Refresh the Inbox.')).toBeVisible()
    await expect(reply).toHaveValue('Keep them for 30 days.')
  })

  await test.step('Org lists the sample members', async () => {
    await openTab('Org')
    await expect(factory.getByText('Alex Example').first()).toBeVisible()
  })

  await test.step('More opens on Health', async () => {
    await openTab('More')
    await expect(
      factory.getByText('No local hub selected. Pick one under More, Local hubs.')
    ).toBeVisible()
  })

  await factory.getByRole('button', { name: 'Close Factory' }).click()
  await expect(factory).toBeHidden()
})
