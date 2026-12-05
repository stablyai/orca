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
  filesWithHits,
  seedVaultLogin,
  startLoginSite,
  stringField,
  type CliRun,
  type LoginSite
} from './agent-login-harness'

const SITE_C_EXPECTS = 'e2e-unused-expected-0000'
const AUDIT_FILE = 'agent-login-audit.log'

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

  // Each piece set up is torn down in finally, even when a later setup step throws.
  const sites: LoginSite[] = []
  const startSite = async (expected: string): Promise<LoginSite> => {
    const site = await startLoginSite(expected)
    sites.push(site)
    return site
  }
  let removeCliHome = (): void => {}

  try {
    const siteA = await startSite(GOOD_PASSWORD)
    const siteB = await startSite(GOOD_PASSWORD)
    const siteC = await startSite(SITE_C_EXPECTS)
    const agentCli = await createAgentCli(electronApp, seededRepoPath)
    removeCliHome = agentCli.removeCliHome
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
    } = agentCli
    /** A command the agent may still run: it must succeed, so its output is a real read. */
    const allowed = async (args: string[]): Promise<CliRun> => {
      const run = await cli(args)
      expect(run.code, `orca ${args.join(' ')}\n${run.stdout}\n${run.stderr}`).toBe(0)
      return run
    }
    /** Waits for the text, retrying while Orca checks that a new document is not the filled one. */
    const waitForText = async (page: string, text: string): Promise<void> => {
      await expect
        .poll(async () => {
          const run = await cli(['wait', '--page', page, '--text', text, '--json'])
          return `${run.code} ${errorCodeOf(run)}`
        })
        .toBe('0 ')
    }
    /** The sealed agent login record's lines, which only Settings can open. */
    const auditLines = (): string[] => {
      const files = [...new Set([...filesUnder(userDataDir), ...filesUnder(appHome)])].filter(
        (file) => path.basename(file) === AUDIT_FILE
      )
      expect(files).toHaveLength(1)
      return readFileSync(files[0], 'latin1')
        .split('\n')
        .filter((line) => line !== '')
    }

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
    // The call was recorded before the fill and again with its result, both lines sealed.
    const recorded = auditLines()
    expect(recorded).toHaveLength(2)
    for (const line of recorded) {
      expect(line).toMatch(/^[A-Za-z0-9+/]+=*$/)
    }
    await allowed(['snapshot', '--page', pageA1, '--json'])
    await allowed(['console', '--page', pageA1, '--json'])
    await allowed(['network', '--page', pageA1, '--json'])
    await allowed(['browser', 'login', '--page', pageA1, '--json'])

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
    await allowed(['snapshot', '--page', pageA2, '--json'])
    await allowed(['snapshot', '--page', pageA2, '--interactive', '--json'])
    await allowed(['console', '--page', pageA2, '--json'])
    await allowed(['network', '--page', pageA2, '--json'])
    await allowed(['intercept', 'list', '--page', pageA2, '--json'])
    // The agent submits with a click; the action's effects are part of what it reads.
    const submitRef = await refOf(pageA2, 'button', 'Sign in')
    await allowed(['click', '--page', pageA2, '--element', submitRef, '--json'])
    await waitForText(pageA2, 'Welcome')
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
    await allowed(['network', '--page', pageA2, '--json'])
    await allowed(['console', '--page', pageA2, '--json'])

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
    const records = auditLines()
    const diskHits = filesWithHits(
      [...filesUnder(userDataDir), ...filesUnder(appHome), ...filesUnder(cliHome)],
      countSecrets
    ).map((file) => path.relative(path.dirname(userDataDir), file))
    console.log(
      `[agent-login-e2e] cli runs=${transcript.length} auditLines=${records.length} cliOutputHits=${countSecrets(agentVisible)} mainLogHits=${countSecrets(logs)} diskFilesWithValue=${JSON.stringify(diskHits)}`
    )
    for (const line of records) {
      expect(line).toMatch(/^[A-Za-z0-9+/]+=*$/)
    }
    expect(countSecrets(agentVisible)).toBe(0)
    expect(countSecrets(logs)).toBe(0)
    expect(diskHits.filter((file) => /log|crash|trace|\.har/i.test(file))).toEqual([])
  } finally {
    removeCliHome()
    await Promise.all(sites.map((site) => site.close()))
  }
})
