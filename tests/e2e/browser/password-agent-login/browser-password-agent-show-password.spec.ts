// After `orca browser login` fills a password, the page itself can make the value visible: a "Show
// password" button turns the field into type=text, and a page script can copy the value into the
// page text, the title, the URL, the console, a request or an alert. The agent then still reads
// `[redacted]` in every reply, and the person's own browser keeps doing what the page asked.
import path from 'node:path'
import type { ElectronApplication } from '@stablyai/playwright-test'
import { expect } from '@stablyai/playwright-test'
import { test } from '../../desktop/electron-fixtures/orca-app'
import { waitForActiveWorktree, waitForSessionReady } from '../../desktop/renderer-probes/store'
import {
  APPROVAL_ENV,
  REVEAL_PASSWORD,
  type CliRun,
  countRevealed,
  createAgentCli,
  filesUnder,
  filesWithHits,
  seedVaultLogin,
  startLoginSite
} from './agent-login-harness'

const REDACTED = '[redacted]'

test.use({ orcaAppExtraEnv: { [APPROVAL_ENV]: 'allow' } })

/** What the person's own browser shows, read from main: the field's type, and whether it holds the
 * saved value (true/false only, so the value itself never lands in test output). */
async function personSees(
  electronApp: ElectronApplication,
  origin: string
): Promise<{ type: string; holdsSaved: boolean }> {
  return electronApp.evaluate(
    async ({ webContents }, args) => {
      const guest = webContents.getAllWebContents().find((w) => w.getURL().startsWith(args.origin))
      if (!guest) {
        return { type: 'no tab', holdsSaved: false }
      }
      return guest.executeJavaScript(
        `({ type: document.getElementById('pw').type, holdsSaved: document.getElementById('pw').value === ${JSON.stringify(args.saved)} })`
      )
    },
    { origin, saved: REVEAL_PASSWORD }
  )
}

test('a page that shows or copies a vault-filled password still keeps it out of every agent reply', async ({
  electronApp,
  orcaPage,
  seededRepoPath
}) => {
  // Why: about 30 CLI runs against a cold Electron app.
  test.setTimeout(240_000)
  await waitForSessionReady(orcaPage)
  await waitForActiveWorktree(orcaPage)

  const mainLog: string[] = []
  electronApp.process().stdout?.on('data', (chunk: Buffer) => mainLog.push(chunk.toString('utf8')))
  electronApp.process().stderr?.on('data', (chunk: Buffer) => mainLog.push(chunk.toString('utf8')))

  const site = await startLoginSite(REVEAL_PASSWORD)
  const { cli, resultOf, errorCodeOf, openTab, refOf, transcript, userDataDir, appHome, cliHome } =
    await createAgentCli(electronApp, seededRepoPath)
  /** A command the agent may still run: it must succeed, so its output is a real read. */
  const allowed = async (args: string[]): Promise<CliRun> => {
    const run = await cli(args)
    expect(run.code, `orca ${args.join(' ')}\n${run.stdout}\n${run.stderr}`).toBe(0)
    return run
  }

  try {
    await seedVaultLogin(orcaPage, site.origin, REVEAL_PASSWORD)
    const page = await openTab(`${site.origin}/reveal`)
    expect(resultOf(await cli(['browser', 'login', '--page', page, '--json'])).status).toBe(
      'filled'
    )

    // 1. The agent clicks the page's "Show password": the field becomes type=text for the person,
    // and neither the click's reply nor the next snapshot carries the value.
    const showRef = await refOf(page, 'button', 'Show password')
    const shown = await cli(['click', '--page', page, '--element', showRef, '--json'])
    expect(shown.code).toBe(0)
    expect(countRevealed(shown.stdout)).toBe(0)
    expect(await personSees(electronApp, site.origin)).toEqual({ type: 'text', holdsSaved: true })
    const snapshot = await cli(['snapshot', '--page', page, '--json'])
    expect(snapshot.code).toBe(0)
    expect(countRevealed(snapshot.stdout)).toBe(0)
    expect(snapshot.stdout).toContain(REDACTED)

    // 2. A page script copies the value into the text, title, URL, console and a request.
    const echoRef = await refOf(page, 'button', 'Echo password')
    const echoed = await cli(['click', '--page', page, '--element', echoRef, '--json'])
    expect(echoed.code).toBe(0)
    expect(countRevealed(echoed.stdout)).toBe(0)
    expect(echoed.stdout).toContain(REDACTED)
    await expect
      .poll(async () => (await cli(['network', '--page', page, '--json'])).stdout)
      .toContain('/echo?p=')
    for (const what of ['title', 'url']) {
      const got = await cli(['get', '--page', page, '--what', what, '--json'])
      expect(got.code).toBe(0)
      expect(countRevealed(got.stdout)).toBe(0)
      expect(got.stdout).toContain(REDACTED)
    }
    const gotText = await cli(['get', '--page', page, '--what', 'text', '--json'])
    expect(errorCodeOf(gotText)).toBe('browser_password_filled')
    for (const args of [
      ['snapshot', '--page', page, '--json'],
      ['snapshot', '--page', page, '--interactive', '--json'],
      ['console', '--page', page, '--json'],
      ['network', '--page', page, '--json'],
      ['tab', 'list', '--json']
    ]) {
      const run = await cli(args)
      expect(run.code, args.join(' ')).toBe(0)
      expect(countRevealed(run.stdout), args.join(' ')).toBe(0)
    }

    // 3. An alert with the value: the agent reads the dialog's text scrubbed, then dismisses it.
    const alertRef = await refOf(page, 'button', 'Alert password')
    const alerted = await cli(['click', '--page', page, '--element', alertRef, '--json'])
    expect(countRevealed(`${alerted.stdout}${alerted.stderr}`)).toBe(0)
    expect(`${alerted.stdout}${alerted.stderr}`).toContain(REDACTED)
    await allowed(['dialog', 'dismiss', '--page', page, '--json'])

    // 4. Pixels and documents of the page are refused while it may show the value.
    for (const command of ['screenshot', 'full-screenshot', 'pdf']) {
      const run = await cli([command, '--page', page, '--json'])
      expect(errorCodeOf(run), command).toBe('browser_password_filled')
    }

    // 5. The agent signs in; on the new document screenshots work again, and replies about the
    // old one (the posted form in the network list) still carry no value.
    const submitRef = await refOf(page, 'button', 'Sign in')
    await allowed(['click', '--page', page, '--element', submitRef, '--json'])
    // Retried while Orca checks that the new document is not the filled one.
    await expect
      .poll(async () => {
        const run = await cli(['wait', '--page', page, '--text', 'Welcome', '--json'])
        return `${run.code} ${errorCodeOf(run)}`
      })
      .toBe('0 ')
    expect(site.posts()).toBe(1)
    await expect
      .poll(async () => {
        const run = await cli(['screenshot', '--page', page, '--json'])
        return `${run.code} ${errorCodeOf(run)}`
      })
      .toBe('0 ')
    await allowed(['network', '--page', page, '--json'])
    await allowed(['console', '--page', page, '--json'])

    // 6. Nothing an agent read carries the value, nor the app's logs.
    const agentVisible = transcript.join('\n')
    const logs = mainLog.join('')
    const diskHits = filesWithHits(
      [...filesUnder(userDataDir), ...filesUnder(appHome), ...filesUnder(cliHome)],
      countRevealed
    ).map((file) => path.relative(path.dirname(userDataDir), file))
    console.log(
      `[show-password-e2e] cli runs=${transcript.length} redactedMarks=${agentVisible.split(REDACTED).length - 1} cliOutputHits=${countRevealed(agentVisible)} mainLogHits=${countRevealed(logs)} diskFilesWithValue=${JSON.stringify(diskHits)}`
    )
    expect(countRevealed(agentVisible)).toBe(0)
    expect(countRevealed(logs)).toBe(0)
    expect(diskHits.filter((file) => /log|crash|trace|\.har/i.test(file))).toEqual([])
  } finally {
    await site.close()
  }
})
