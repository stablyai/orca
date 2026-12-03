// `orca browser login` end to end: a real Electron build, the real CLI, a local sign-in site and
// one made-up account. The person's Touch ID / dialog answer comes from the e2e-only env hook.
import { execFile } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { expect } from '@stablyai/playwright-test'
import { test } from '../../desktop/electron-fixtures/orca-app'
import { resolveElectronExecutable } from '../../desktop/daemon-lifecycle/daemon-generation-runtime-fixture'
import { waitForActiveWorktree, waitForSessionReady } from '../../desktop/renderer-probes/store'

// Made up for this test only. Each must show up nowhere an agent can read.
const GOOD_PASSWORD = 'e2e-Vt9kq-lantern-4417-zz'
const SAVED_WRONG_PASSWORD = 'e2e-Qx3mw-harbor-8820-yy'
const SITE_C_EXPECTS = 'e2e-unused-expected-0000'
const SECRETS = [GOOD_PASSWORD, SAVED_WRONG_PASSWORD]
const USERNAME = 'e2e-alice'
const APPROVAL_ENV = 'ORCA_E2E_BROWSER_PASSWORD_AGENT_APPROVAL'

test.use({ orcaAppExtraEnv: { [APPROVAL_ENV]: 'allow' } })

type LoginSite = { origin: string; posts: () => number; close: () => Promise<void> }

const LOGIN_FORM = `<form method="post" action="/session">
<label>Username <input name="username" autocomplete="username"></label>
<label>Password <input type="password" name="password" autocomplete="current-password"></label>
<button type="submit">Sign in</button></form>`

async function startLoginSite(expected: string): Promise<LoginSite> {
  let posts = 0
  const server: Server = createServer((request, response) => {
    if (request.method === 'POST' && request.url === '/session') {
      posts += 1
      let body = ''
      request.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')))
      request.on('end', () => {
        const form = new URLSearchParams(body)
        if (form.get('username') === USERNAME && form.get('password') === expected) {
          response.writeHead(303, { location: '/home' }).end()
          return
        }
        response
          .writeHead(200, { 'content-type': 'text/html' })
          .end(`<!doctype html><title>Sign in</title><p>Wrong password</p>${LOGIN_FORM}`)
      })
      return
    }
    if (request.url === '/home') {
      response.writeHead(200, { 'content-type': 'text/html' }).end('<h1>Welcome</h1>')
      return
    }
    response
      .writeHead(200, { 'content-type': 'text/html' })
      .end(
        `<!doctype html><title>Sign in</title>${LOGIN_FORM}<script>console.log('login page ready')</script>`
      )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    origin: `http://127.0.0.1:${port}`,
    posts: () => posts,
    close: () => new Promise((resolve) => server.close(() => resolve()))
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Reads a child object's string field, or '' when the shape is not there. */
function stringField(value: unknown, key: string): string {
  return isRecord(value) && typeof value[key] === 'string' ? value[key] : ''
}

type CliRun = { code: number; stdout: string; stderr: string; json: unknown }

function countSecrets(text: string): number {
  return SECRETS.reduce((total, secret) => total + text.split(secret).length - 1, 0)
}

function filesUnder(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    const stat = statSync(full, { throwIfNoEntry: false })
    if (stat?.isDirectory()) {
      out.push(...filesUnder(full))
    } else if (stat?.isFile() && stat.size < 50 * 1024 * 1024) {
      out.push(full)
    }
  }
  return out
}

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
  const userDataDir = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  const appHome = await electronApp.evaluate(({ app }) => app.getPath('home'))
  const cliHome = mkdtempSync(path.join(os.tmpdir(), 'orca-e2e-cli-home-'))
  // Why strip ORCA_*: a developer shell inside Orca names the developer's own Orca profile.
  const cliEnv: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith('ORCA_') && key !== 'ELECTRON_RUN_AS_NODE'
    )
  )
  Object.assign(cliEnv, {
    HOME: cliHome,
    ORCA_USER_DATA_PATH: userDataDir,
    // Any launch the CLI attempts must start this build, never an installed Orca.
    ORCA_APP_EXECUTABLE: resolveElectronExecutable(process.cwd()),
    ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT: '1'
  })
  const transcript: string[] = []
  const cli = (args: string[]): Promise<CliRun> =>
    new Promise((resolve) => {
      execFile(
        process.execPath,
        [path.join(process.cwd(), 'out', 'cli', 'index.js'), ...args],
        { cwd: seededRepoPath, env: cliEnv, maxBuffer: 20 * 1024 * 1024, timeout: 120_000 },
        (error, stdout, stderr) => {
          transcript.push(`$ orca ${args.join(' ')}\n${stdout}\n${stderr}`)
          let json: unknown = null
          try {
            json = JSON.parse(stdout)
          } catch {
            json = null
          }
          const code = error && typeof error.code === 'number' ? error.code : error ? 1 : 0
          resolve({ code, stdout, stderr, json })
        }
      )
    })
  const resultOf = (run: CliRun): Record<string, unknown> => {
    const result = isRecord(run.json) ? run.json.result : null
    if (!isRecord(result)) {
      throw new Error(`no JSON result (exit ${run.code}):\n${run.stdout}\n${run.stderr}`)
    }
    return result
  }
  const errorCodeOf = (run: CliRun): string =>
    `${run.stdout}\n${run.stderr}`.match(/browser_password_[a-z_]+/)?.[0] ?? ''
  const openTab = async (url: string): Promise<string> => {
    const page = String(
      resultOf(await cli(['tab', 'create', '--url', url, '--json'])).browserPageId
    )
    await cli(['wait', '--page', page, '--load', 'load', '--json'])
    return page
  }
  const refOf = async (page: string, role: string, name: string): Promise<string> => {
    const run = await cli(['snapshot', '--page', page, '--interactive', '--json'])
    const refs = resultOf(run).refs
    const ref = Object.entries(isRecord(refs) ? refs : {}).find(
      ([, el]) => stringField(el, 'role') === role && stringField(el, 'name') === name
    )?.[0]
    if (!ref) {
      throw new Error(`no ${role} "${name}" in snapshot:\n${run.stdout}`)
    }
    return `@${ref}`
  }
  const fieldValue = async (page: string, name: string): Promise<string> => {
    const run = await cli([
      'get',
      '--page',
      page,
      '--what',
      'value',
      '--element',
      await refOf(page, 'textbox', name),
      '--json'
    ])
    return JSON.stringify(resultOf(run))
  }

  try {
    // Seed the vault the way Settings > Passwords > Add does.
    for (const [site, password] of [
      [siteA.origin, GOOD_PASSWORD],
      [siteC.origin, SAVED_WRONG_PASSWORD]
    ]) {
      const added = await orcaPage.evaluate(
        (args) => window.api.browserPasswords.addEntry({ browserProfileId: 'default', ...args }),
        { site, username: USERNAME, password, note: '' }
      )
      expect(added).toEqual({ ok: true })
    }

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
    // A new document: script is allowed again.
    const evalAfter = await cli([
      'eval',
      '--page',
      pageA2,
      '--expression',
      'document.title',
      '--json'
    ])
    expect(errorCodeOf(evalAfter)).toBe('')
    expect(evalAfter.code).toBe(0)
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
