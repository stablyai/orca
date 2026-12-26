// Per-login agent access and the agent sign-in record, end to end: an allowed bot signs in with no
// prompt, any other caller is asked, "Never" hides the login and refuses it, and the sealed record
// file never holds the password or the username.
import { readFileSync } from 'node:fs'
import { expect } from '@stablyai/playwright-test'
import type { BrowserPasswordAgentAccess } from '../../../../src/shared/browser/passwords/browser-password-agent-access'
import { test } from '../../desktop/electron-fixtures/orca-app'
import { waitForActiveWorktree, waitForSessionReady } from '../../desktop/renderer-probes/store'
import {
  APPROVAL_ENV,
  GOOD_PASSWORD,
  USERNAME,
  countSecrets,
  createAgentCli,
  filesUnder,
  seedVaultLogin,
  startLoginSite,
  stringField
} from './agent-login-harness'

const BOTS_ENV = 'ORCA_E2E_BROWSER_PASSWORD_AGENT_BOTS'
// Made-up tokens standing in for the ORCA_BOT_TOOLS_TOKEN two bots' runs would carry.
const ALLOWED_BOT = { token: 'e2e-bot-token-allowed', id: 'e2e-bot-1' }
const OTHER_BOT = { token: 'e2e-bot-token-other', id: 'e2e-bot-2' }
const ACCESS_REAUTH_REASON = 'change which agents can use a saved password'

// 'deny' answers every confirm with no: a caller that reaches the confirm step is refused.
test.use({
  orcaAppExtraEnv: {
    [APPROVAL_ENV]: 'deny',
    [BOTS_ENV]: JSON.stringify({
      [ALLOWED_BOT.token]: ALLOWED_BOT.id,
      [OTHER_BOT.token]: OTHER_BOT.id
    })
  }
})

test('agent access per saved login: allow-listed bots, ask, never, and the sealed record', async ({
  electronApp,
  orcaPage,
  seededRepoPath
}) => {
  // Why: about 15 CLI runs against a cold Electron app.
  test.setTimeout(180_000)
  await waitForSessionReady(orcaPage)
  await waitForActiveWorktree(orcaPage)
  // Touch ID stands in so changing access goes through the same re-auth as showing a password.
  await electronApp.evaluate(({ systemPreferences }) => {
    process.env.E2E_TOUCH_ID_REASONS = ''
    systemPreferences.canPromptTouchID = () => true
    systemPreferences.promptTouchID = async (reason: string) => {
      process.env.E2E_TOUCH_ID_REASONS += `${reason}\n`
    }
  })
  const site = await startLoginSite(GOOD_PASSWORD)
  const { cli, resultOf, openTab, transcript, userDataDir, removeCliHome } = await createAgentCli(
    electronApp,
    seededRepoPath
  ).catch(async (error) => {
    await site.close()
    throw error
  })
  const asBot = (bot: { token: string }) => ({ ORCA_BOT_TOOLS_TOKEN: bot.token })
  const login = async (args: string[], env: NodeJS.ProcessEnv = {}) => {
    const page = await openTab(`${site.origin}/login`)
    return resultOf(
      await cli(['browser', 'login', '--page', page, ...args, '--submit', '--json'], env)
    )
  }
  const setAccess = (entryId: string, access: BrowserPasswordAgentAccess) =>
    orcaPage.evaluate(
      (args) =>
        window.api.browserPasswords.setAgentAccess({
          browserProfileId: 'default',
          entryId: args.entryId,
          access: args.access
        }),
      { entryId, access }
    )

  try {
    await seedVaultLogin(orcaPage, site.origin, GOOD_PASSWORD)
    const listPage = await openTab(`${site.origin}/login`)
    const listed = resultOf(await cli(['browser', 'logins', '--page', listPage, '--json']))
    const entryId = Array.isArray(listed.entries) ? stringField(listed.entries[0], 'id') : ''
    expect(entryId).not.toBe('')

    expect(
      await setAccess(entryId, { mode: 'allow', callers: [{ kind: 'bot', botId: ALLOWED_BOT.id }] })
    ).toEqual({ ok: true })
    if (process.platform === 'darwin') {
      const reasons = await electronApp.evaluate(() => process.env.E2E_TOUCH_ID_REASONS ?? '')
      expect(reasons).toContain(ACCESS_REAUTH_REASON)
    }

    // 1. The allowed bot signs in although every confirm would say no: it was never asked.
    expect(await login([], asBot(ALLOWED_BOT))).toEqual({ status: 'signed_in', entryId })
    expect(site.posts()).toBe(1)

    // 2. A bot not on the list, and a caller with no bot token, reach the confirm and are refused.
    expect((await login([], asBot(OTHER_BOT))).status).toBe('denied')
    expect((await login([])).status).toBe('denied')
    expect(site.posts()).toBe(1)
    // With the confirm answering yes, the same bot signs in, so it was the confirm that refused.
    await electronApp.evaluate((_electron, name) => {
      process.env[name] = 'allow'
    }, APPROVAL_ENV)
    expect(await login([], asBot(OTHER_BOT))).toEqual({ status: 'signed_in', entryId })
    expect(site.posts()).toBe(2)

    // 3. Never: logins leaves it out, login --entry refuses it and says why, nothing is filled.
    expect(await setAccess(entryId, { mode: 'never' })).toEqual({ ok: true })
    const offPage = await openTab(`${site.origin}/login`)
    expect(resultOf(await cli(['browser', 'logins', '--page', offPage, '--json']))).toEqual({
      origin: site.origin,
      entries: []
    })
    const off = await login(['--entry', entryId], asBot(ALLOWED_BOT))
    expect(off.status).toBe('denied')
    expect(JSON.stringify(off)).toContain('Agent use is off for this saved login')
    expect(site.posts()).toBe(2)

    // 4. One record per login call, newest first, readable only through Settings' IPC.
    const records = await orcaPage.evaluate(
      (id) =>
        window.api.browserPasswords.listAgentAudit({ browserProfileId: 'default', entryId: id }),
      entryId
    )
    const lines = (records ?? []).map((record) => ({
      caller: record.caller,
      approval: record.approval,
      result: record.result,
      pageOrigin: record.pageOrigin,
      browserProfileId: record.browserProfileId
    }))
    console.log(`[agent-access-e2e] records ${JSON.stringify(lines)}`)
    const bot = (id: string) => ({ kind: 'bot', id, verified: true })
    const common = { pageOrigin: site.origin, browserProfileId: 'default' }
    expect(lines).toHaveLength(5)
    expect(lines[0]).toEqual({
      ...common,
      caller: bot(ALLOWED_BOT.id),
      approval: 'denied',
      result: 'denied'
    })
    expect(lines[1]).toEqual({
      ...common,
      caller: bot(OTHER_BOT.id),
      approval: 'dialog',
      result: 'signed_in'
    })
    expect(lines[2]).toMatchObject({ approval: 'denied', result: 'denied' })
    expect(lines[2].caller.verified).toBe(false)
    expect(lines[3]).toEqual({
      ...common,
      caller: bot(OTHER_BOT.id),
      approval: 'denied',
      result: 'denied'
    })
    expect(lines[4]).toEqual({
      ...common,
      caller: bot(ALLOWED_BOT.id),
      approval: 'allow-rule',
      result: 'signed_in'
    })

    // 5. The record file is sealed line by line: no password, no username, no plain JSON.
    const auditFiles = filesUnder(userDataDir).filter((file) =>
      file.endsWith('agent-login-audit.log')
    )
    expect(auditFiles).toHaveLength(1)
    const raw = readFileSync(auditFiles[0]).toString('latin1')
    // Five calls, and the two that went ahead wrote a started line before the fill.
    expect(raw.split('\n').filter(Boolean)).toHaveLength(7)
    const usernameHits = raw.split(USERNAME).length - 1
    console.log(
      `[agent-access-e2e] audit bytes=${raw.length} secretHits=${countSecrets(raw)} usernameHits=${usernameHits} plainJson=${raw.includes('"approval"')}`
    )
    expect(countSecrets(raw)).toBe(0)
    expect(usernameHits).toBe(0)
    expect(raw).not.toContain('"approval"')

    const agentVisible = transcript.join('\n')
    console.log(
      `[agent-access-e2e] cli runs=${transcript.length} cliOutputHits=${countSecrets(agentVisible)}`
    )
    expect(countSecrets(agentVisible)).toBe(0)
  } finally {
    await site.close()
    removeCliHome()
  }
})
