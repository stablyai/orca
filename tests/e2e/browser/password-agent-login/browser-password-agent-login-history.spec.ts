// `orca browser login` and the tab's history: going back to a page Orca filled must not hand the
// agent the password, whether the browser shows the same document again from its back/forward
// cache or loads the page again and restores form values itself.
import { expect } from '@stablyai/playwright-test'
import { test } from '../../desktop/electron-fixtures/orca-app'
import { waitForActiveWorktree, waitForSessionReady } from '../../desktop/renderer-probes/store'
import {
  APPROVAL_ENV,
  GOOD_PASSWORD,
  USERNAME,
  countSecrets,
  createAgentCli,
  seedVaultLogin,
  startLoginSite
} from './agent-login-harness'

test.use({ orcaAppExtraEnv: { [APPROVAL_ENV]: 'allow' } })

test('going back to a filled sign-in page never gives the agent the password', async ({
  electronApp,
  orcaPage,
  seededRepoPath
}) => {
  // Why: about 20 CLI runs against a cold Electron app, two of them history navigations.
  test.setTimeout(180_000)
  await waitForSessionReady(orcaPage)
  await waitForActiveWorktree(orcaPage)
  const site = await startLoginSite(GOOD_PASSWORD)
  const agentCli = await createAgentCli(electronApp, seededRepoPath).catch(async (error) => {
    await site.close()
    throw error
  })
  const { cli, resultOf, errorCodeOf, openTab, refOf, fieldValue, transcript } = agentCli
  const consoleText = async (page: string): Promise<string> =>
    JSON.stringify((await cli(['console', '--page', page, '--json'])).json)
  // After a navigation in a tab that had a fill, Orca first asks the new document whether it is
  // the filled one; script is refused with "try again" for that moment.
  const evalWhenAllowed = async (page: string, expression: string): Promise<unknown> => {
    let result: unknown = null
    await expect
      .poll(async () => {
        const run = await cli(['eval', '--page', page, '--expression', expression, '--json'])
        result = run.code === 0 ? resultOf(run).result : null
        return `${run.code} ${errorCodeOf(run)}`
      })
      .toBe('0 ')
    return result
  }

  try {
    await seedVaultLogin(orcaPage, site.origin, GOOD_PASSWORD)

    // Fill without submitting, leave for another page, come back.
    const page = await openTab(`${site.origin}/login`)
    expect(resultOf(await cli(['browser', 'login', '--page', page, '--json'])).status).toBe(
      'filled'
    )
    await cli(['goto', '--page', page, '--url', `${site.origin}/other`, '--json'])
    // A different document: the agent's script runs there.
    expect(await evalWhenAllowed(page, 'document.title')).toBe('Sign in')
    await cli(['back', '--page', page, '--json'])
    await cli(['wait', '--page', page, '--text', 'Username', '--json'])

    // Orca's Electron never restores a page from the back/forward cache (Electron's tab delegate
    // does not support it, and the test runner also turns it off), so going back loads the page
    // again. If a later Electron does restore it, Orca asks the shown document whether it was
    // filled and keeps script and value reads blocked (unit-tested in the page guard and preload).
    expect(await consoleText(page)).toContain('pageshow /login persisted=false')

    // The browser's own form restore on that reload never brings a password back.
    expect(await fieldValue(page, 'Password')).toBe(JSON.stringify({ value: '' }))
    const username = await fieldValue(page, 'Username')
    expect([JSON.stringify({ value: '' }), JSON.stringify({ value: USERNAME })]).toContain(username)
    console.log(`[agent-login-history-e2e] after back: username field ${username}`)
    // So the agent's script, which runs again on this fresh document, finds nothing to read.
    expect(
      await evalWhenAllowed(page, 'document.querySelector("input[type=password]").value')
    ).toBe('')
    const waitFn = await cli(['wait', '--page', page, '--fn', 'true', '--json'])
    expect(`${waitFn.code} ${errorCodeOf(waitFn)}`).toBe('0 ')

    // Snapshots show a filled password field with a fixed mask, never one dot per character.
    const masked = await openTab(`${site.origin}/login`)
    expect(resultOf(await cli(['browser', 'login', '--page', masked, '--json'])).status).toBe(
      'filled'
    )
    const snapshot = JSON.stringify(
      (await cli(['snapshot', '--page', masked, '--interactive', '--json'])).json
    )
    expect(snapshot).toContain('textbox \\"Password\\" [ref=')
    expect(snapshot).toContain(': ••••••••\\n')
    expect(snapshot).not.toContain('•'.repeat(9))
    await refOf(masked, 'textbox', 'Password')

    const agentVisible = transcript.join('\n')
    console.log(
      `[agent-login-history-e2e] cli runs=${transcript.length} cliOutputHits=${countSecrets(agentVisible)}`
    )
    expect(countSecrets(agentVisible)).toBe(0)
  } finally {
    agentCli.removeCliHome()
    await site.close()
  }
})
