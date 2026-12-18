// Shared pieces of the `orca browser login` e2e specs: a local sign-in site, one made-up account,
// and the real CLI run against the Electron build under test with the developer's Orca env removed.
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { ElectronApplication, Page } from '@stablyai/playwright-test'
import { expect } from '@stablyai/playwright-test'
import { resolveElectronExecutable } from '../../desktop/daemon-lifecycle/daemon-generation-runtime-fixture'

export { filesUnder, filesWithHits } from './leak-scan-files'

// Made up for these tests only. Each must show up nowhere an agent can read.
export const GOOD_PASSWORD = 'e2e-Vt9kq-lantern-4417-zz'
export const SAVED_WRONG_PASSWORD = 'e2e-Qx3mw-harbor-8820-yy'
export const SECRETS = [GOOD_PASSWORD, SAVED_WRONG_PASSWORD]
// Has every character a reply encoding writes differently (quote, &, <, >, ', +, %, space), so a
// copy can turn up raw, JSON escaped, URL encoded or as HTML entities.
export const REVEAL_PASSWORD = `e2e-Rv7qx "&<zqpyr>'+% 5531-kite`
// Parts of REVEAL_PASSWORD that read the same in all those encodings: any copy, or a cut-off part
// of one, shows at least one of them.
const REVEAL_PIECES = ['Rv7qx', 'zqpyr', '5531-kite']
export const USERNAME = 'e2e-alice'
export const APPROVAL_ENV = 'ORCA_E2E_BROWSER_PASSWORD_AGENT_APPROVAL'

export type LoginSite = { origin: string; posts: () => number; close: () => Promise<void> }

const LOGIN_FORM = `<form method="post" action="/session">
<label>Username <input name="username" autocomplete="username"></label>
<label>Password <input type="password" name="password" autocomplete="current-password"></label>
<button type="submit">Sign in</button></form>`

// Logs how each showing of the page came about, so a spec can tell a back/forward-cache restore
// (`persisted=true`) from a fresh load.
const PAGE_SHOW_LOG = `<script>addEventListener('pageshow', (e) => console.log('pageshow ' + location.pathname + ' persisted=' + e.persisted))</script>`

const html = (body: string): string =>
  `<!doctype html><title>Sign in</title>${body}${PAGE_SHOW_LOG}`

// A sign-in form whose own buttons show and copy the password, the way real pages can: "Show
// password" turns the field into type=text; "Echo password" copies the value into the page text,
// the title, the URL, the console and a request; "Alert password" puts it in an alert.
const REVEAL_FORM = `<form method="post" action="/session">
<label>Username <input name="username" autocomplete="username"></label>
<label>Password <input id="pw" type="password" name="password" autocomplete="current-password"></label>
<button type="button" id="show">Show password</button>
<button type="button" id="echo">Echo password</button>
<button type="button" id="alert">Alert password</button>
<button type="submit">Sign in</button></form>
<p id="echoed"></p>
<script>
const pw = document.getElementById('pw')
document.getElementById('show').onclick = () => { pw.type = pw.type === 'password' ? 'text' : 'password' }
document.getElementById('echo').onclick = () => {
  const v = pw.value
  document.getElementById('echoed').textContent = 'You typed ' + v
  document.title = 'Typed ' + v
  history.replaceState(null, '', '/reveal?typed=' + encodeURIComponent(v))
  console.log('typed ' + v)
  console.error('typed ' + JSON.stringify(v))
  fetch('/echo?p=' + encodeURIComponent(v)).catch(() => {})
}
document.getElementById('alert').onclick = () => alert('typed ' + pw.value)
</script>`

/**
 * Routes: `/login`, `/other`, `/home`, `/reveal` (REVEAL_FORM), `/echo` (answers with what it was
 * sent), and `POST /session`, which signs in on the right password and shows the form again
 * otherwise.
 */
export async function startLoginSite(expected: string): Promise<LoginSite> {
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
          .end(html(`<p>Wrong password</p>${LOGIN_FORM}`))
      })
      return
    }
    if (request.url === '/home') {
      response.writeHead(200, { 'content-type': 'text/html' }).end(html('<h1>Welcome</h1>'))
      return
    }
    if (request.url?.startsWith('/reveal')) {
      response.writeHead(200, { 'content-type': 'text/html' }).end(html(REVEAL_FORM))
      return
    }
    if (request.url?.startsWith('/echo')) {
      const sent = new URL(request.url, 'http://site.test').searchParams.get('p') ?? ''
      response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ echo: sent }))
      return
    }
    if (request.url === '/other') {
      response.writeHead(200, { 'content-type': 'text/html' }).end(html('<h1>Other page</h1>'))
      return
    }
    response
      .writeHead(200, { 'content-type': 'text/html' })
      .end(html(`${LOGIN_FORM}<script>console.log('login page ready')</script>`))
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

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Reads a child object's string field, or '' when the shape is not there. */
export function stringField(value: unknown, key: string): string {
  return isRecord(value) && typeof value[key] === 'string' ? value[key] : ''
}

export function countSecrets(text: string): number {
  return SECRETS.reduce((total, secret) => total + text.split(secret).length - 1, 0)
}

/** Copies of REVEAL_PASSWORD in any reply encoding, cut-off parts included. */
export function countRevealed(text: string): number {
  return REVEAL_PIECES.reduce((total, piece) => total + text.split(piece).length - 1, 0)
}

/** Saves one login in the vault the way Settings > Passwords > Add does. */
export async function seedVaultLogin(
  orcaPage: Page,
  site: string,
  password: string
): Promise<void> {
  const added = await orcaPage.evaluate(
    (args) => window.api.browserPasswords.addEntry({ browserProfileId: 'default', ...args }),
    { site, username: USERNAME, password, note: '' }
  )
  expect(added).toEqual({ ok: true })
}

export type CliRun = { code: number; stdout: string; stderr: string; json: unknown }

export async function createAgentCli(electronApp: ElectronApplication, cwd: string) {
  const userDataDir = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  const appHome = await electronApp.evaluate(({ app }) => app.getPath('home'))
  // Any launch the CLI attempts must start this build, never an installed Orca.
  const appExecutable = resolveElectronExecutable(process.cwd())
  // The caller removes it with removeCliHome once the test is done with it.
  const cliHome = mkdtempSync(path.join(os.tmpdir(), 'orca-e2e-cli-home-'))
  // Why strip ORCA_*: a developer shell inside Orca names the developer's own Orca profile.
  const cliEnv: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith('ORCA_') && key !== 'ELECTRON_RUN_AS_NODE'
    )
  )
  Object.assign(cliEnv, {
    HOME: cliHome,
    ORCA_BACKGROUND_LAUNCH: '1',
    ORCA_USER_DATA_PATH: userDataDir,
    ORCA_APP_EXECUTABLE: appExecutable,
    ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT: '1'
  })
  const transcript: string[] = []
  // `extraEnv` is what one run adds, e.g. the made-up bot token a bot's run would carry.
  const cli = (args: string[], extraEnv: NodeJS.ProcessEnv = {}): Promise<CliRun> =>
    new Promise((resolve) => {
      execFile(
        process.execPath,
        [path.join(process.cwd(), 'out', 'cli', 'index.js'), ...args],
        { cwd, env: { ...cliEnv, ...extraEnv }, maxBuffer: 20 * 1024 * 1024, timeout: 120_000 },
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
  const getValue = async (page: string, name: string): Promise<CliRun> =>
    cli([
      'get',
      '--page',
      page,
      '--what',
      'value',
      '--element',
      await refOf(page, 'textbox', name),
      '--json'
    ])
  const fieldValue = async (page: string, name: string): Promise<string> =>
    JSON.stringify(resultOf(await getValue(page, name)))
  return {
    cli,
    resultOf,
    errorCodeOf,
    openTab,
    refOf,
    getValue,
    fieldValue,
    transcript,
    userDataDir,
    appHome,
    cliHome,
    removeCliHome: () => rmSync(cliHome, { recursive: true, force: true })
  }
}
