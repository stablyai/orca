// `orca browser login` end to end: a real Electron build, the real CLI, a local sign-in site and
// one made-up account. The person's Touch ID / dialog answer comes from the e2e-only env hook.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect } from '@stablyai/playwright-test'
import { test } from '../../desktop/electron-fixtures/orca-app'
import { waitForActiveWorktree, waitForSessionReady } from '../../desktop/renderer-probes/store'
import {
  APPROVAL_ENV,
  GOOD_PASSWORD,
  SAVED_WRONG_PASSWORD,
  USERNAME,
  countSecrets,
  createAgentCli,
  filesUnder,
  seedVaultLogin,
  startLoginSite,
  stringField
} from './agent-login-harness'

const SITE_C_EXPECTS = 'e2e-unused-expected-0000'

test.use({ orcaAppExtraEnv: { [APPROVAL_ENV]: 'allow' } })

test('orca browser login signs in from the vault without the password reaching the agent', async ({
  electronApp,
  orcaPage,
  seededRepoPath
}) => {
  // Why: about 45 CLI runs against a cold Electron app, plus the tracker's 6 s failure window.
  test.setTimeout(300_000)
  await waitForSessionReady(orcaPage)
  await waitForActiveWorktree(orcaPage)

  const mainLog: string[] = []
  electronApp.process().stdout?.on('data', (chunk: Buffer) => mainLog.push(chunk.toString('utf8')))
  electronApp.process().stderr?.on('data', (chunk: Buffer) => mainLog.push(chunk.toString('utf8')))

  const siteA = await startLoginSite(GOOD_PASSWORD)
  const siteB = await startLoginSite(GOOD_PASSWORD)
  const siteC = await startLoginSite(SITE_C_EXPECTS)
  const {
    cli,
    resultOf,
    errorCodeOf,
    openTab,
    refOf,
    fieldValue,
    transcript,
    userDataDir,
    appHome,
    cliHome
  } = await createAgentCli(electronApp, seededRepoPath)

  try {
    await seedVaultLogin(orcaPage, siteA.origin, GOOD_PASSWORD)
    await seedVaultLogin(orcaPage, siteC.origin, SAVED_WRONG_PASSWORD)

    // 1. login --submit signs in.
    const pageA1 = await openTab(`${siteA.origin}/login`)
    const logins = resultOf(await cli(['browser', 'logins', '--page', pageA1, '--json']))
    expect(logins).toMatchObject({
      origin: siteA.origin,
      entries: [{ origin: siteA.origin, username: USERNAME }]
    })
    const entryA = Array.isArray(logins.entries) ? stringField(logins.entries[0], 'id') : ''
    expect(entryA).not.toBe('')
    const signedIn = resultOf(
      await cli(['browser', 'login', '--page', pageA1, '--submit', '--json'])
    )
    expect(signedIn).toEqual({ status: 'signed_in', entryId: entryA })
    expect(siteA.posts()).toBe(1)
    await cli(['snapshot', '--page', pageA1, '--json'])
    await cli(['console', '--page', pageA1, '--json'])
    await cli(['network', '--page', pageA1, '--json'])
    await cli(['browser', 'login', '--page', pageA1, '--json'])

    // 4. After a fill (no submit), script and value reads are refused until a new document.
    const pageA2 = await openTab(`${siteA.origin}/login`)
    const filled = resultOf(await cli(['browser', 'login', '--page', pageA2, '--json']))
    expect(filled.status).toBe('filled')
    const evalRun = await cli([
      'eval',
      '--page',
      pageA2,
      '--expression',
      'document.title',
      '--json'
    ])
    expect(errorCodeOf(evalRun)).toBe('browser_password_filled')
    const execRun = await cli(['exec', '--page', pageA2, '--command', 'get title', '--json'])
    expect(errorCodeOf(execRun)).toBe('browser_password_filled')
    const passwordRef = await refOf(pageA2, 'textbox', 'Password')
    const getRun = await cli([
      'get',
      '--page',
      pageA2,
      '--what',
      'value',
      '--element',
      passwordRef,
      '--json'
    ])
    expect(errorCodeOf(getRun)).toBe('browser_password_filled')
    const getTextRun = await cli([
      'get',
      '--page',
      pageA2,
      '--what',
      'text',
      '--element',
      passwordRef,
      '--json'
    ])
    expect(errorCodeOf(getTextRun)).toBe('browser_password_filled')
    const waitFnRun = await cli(['wait', '--page', pageA2, '--fn', 'true', '--json'])
    expect(errorCodeOf(waitFnRun)).toBe('browser_password_filled')
    const captureRun = await cli(['capture', 'start', '--page', pageA2, '--json'])
    expect(errorCodeOf(captureRun)).toBe('browser_password_filled')
    const interceptRun = await cli(['intercept', 'enable', '--page', pageA2, '--json'])
    expect(errorCodeOf(interceptRun)).toBe('browser_password_filled')
    // Reads that stay allowed must not carry the value either (counted below).
    await cli(['snapshot', '--page', pageA2, '--json'])
    await cli(['snapshot', '--page', pageA2, '--interactive', '--json'])
    await cli(['console', '--page', pageA2, '--json'])
    await cli(['network', '--page', pageA2, '--json'])
    await cli(['intercept', 'list', '--page', pageA2, '--json'])
    // The agent submits with a click; the action's effects are part of what it reads.
    const submitRef = await refOf(pageA2, 'button', 'Sign in')
    await cli(['click', '--page', pageA2, '--element', submitRef, '--json'])
    await cli(['wait', '--page', pageA2, '--text', 'Welcome', '--json'])
    expect(siteA.posts()).toBe(2)
    // A new document: script is allowed again, once Orca has checked it is not the filled one.
    await expect
      .poll(async () => {
        const run = await cli([
          'eval',
          '--page',
          pageA2,
          '--expression',
          'document.title',
          '--json'
        ])
        return `${run.code} ${errorCodeOf(run)}`
      })
      .toBe('0 ')
    await cli(['network', '--page', pageA2, '--json'])
    await cli(['console', '--page', pageA2, '--json'])

    // 3. A different origin gets nothing, not even by naming site A's entry id.
    const pageB = await openTab(`${siteB.origin}/login`)
    expect(resultOf(await cli(['browser', 'logins', '--page', pageB, '--json']))).toEqual({
      origin: siteB.origin,
      entries: []
    })
    const onB = resultOf(await cli(['browser', 'login', '--page', pageB, '--submit', '--json']))
    expect(onB.status).toBe('no_vault_item')
    const onBById = resultOf(
      await cli(['browser', 'login', '--page', pageB, '--entry', entryA, '--submit', '--json'])
    )
    expect(onBById.status).toBe('no_vault_item')
    expect(await fieldValue(pageB, 'Password')).toBe(JSON.stringify({ value: '' }))
    expect(siteB.posts()).toBe(0)

    // 5. A wrong saved password: failed once, never resubmitted.
    const pageC = await openTab(`${siteC.origin}/login`)
    const failed = resultOf(await cli(['browser', 'login', '--page', pageC, '--submit', '--json']))
    expect(failed.status).toBe('failed')
    // Proving there was no resubmit means letting the tracker's 6 s same-document window pass.
    // ast-grep-ignore: test-no-real-time-wait -- an absence check has no condition to wait on
    await new Promise((resolve) => setTimeout(resolve, 8000))
    expect(siteC.posts()).toBe(1)

    // 6. The person declines: denied, nothing filled, nothing submitted.
    await electronApp.evaluate((_electron, name) => {
      process.env[name] = 'deny'
    }, APPROVAL_ENV)
    const pageA3 = await openTab(`${siteA.origin}/login`)
    const denied = resultOf(await cli(['browser', 'login', '--page', pageA3, '--submit', '--json']))
    expect(denied.status).toBe('denied')
    expect(await fieldValue(pageA3, 'Password')).toBe(JSON.stringify({ value: '' }))
    expect(await fieldValue(pageA3, 'Username')).toBe(JSON.stringify({ value: '' }))
    expect(siteA.posts()).toBe(2)

    // 2. The password appears nowhere an agent reads: CLI output, snapshots, effects, console,
    // network, and the app's own logs.
    const agentVisible = transcript.join('\n')
    const logs = mainLog.join('')
    const diskHits = [...filesUnder(userDataDir), ...filesUnder(appHome), ...filesUnder(cliHome)]
      .filter((file) => countSecrets(readFileSync(file).toString('latin1')) > 0)
      .map((file) => path.relative(path.dirname(userDataDir), file))
    console.log(
      `[agent-login-e2e] cli runs=${transcript.length} cliOutputHits=${countSecrets(agentVisible)} mainLogHits=${countSecrets(logs)} diskFilesWithValue=${JSON.stringify(diskHits)}`
    )
    expect(countSecrets(agentVisible)).toBe(0)
    expect(countSecrets(logs)).toBe(0)
    expect(diskHits.filter((file) => /log|crash|trace|\.har/i.test(file))).toEqual([])
  } finally {
    await Promise.all([siteA.close(), siteB.close(), siteC.close()])
  }
})
