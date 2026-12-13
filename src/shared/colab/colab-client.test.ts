import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as ProcessHost from '@orca/process-host'
import { withColab, type Colab } from './colab-client'

let root: string
let providerFile: string
let credentials: string
let config: string
const session = 'f3aa6cb5-f2d1-44ad-b39a-3fa9a5db64c1'

vi.mock('@orca/process-host', async (importOriginal) => {
  const actual = await importOriginal<typeof ProcessHost>()
  return {
    ...actual,
    spawnProcess: (options: Parameters<typeof actual.spawnProcess>[0]) =>
      actual.spawnProcess({
        ...options,
        program: process.execPath,
        args: [providerFile, ...(options.args ?? [])]
      })
  }
})

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-colab-provider-')))
  providerFile = path.join(root, 'provider.cjs')
  credentials = path.join(root, 'adc.json')
  config = path.join(root, 'sessions.json')
  await writeFile(
    credentials,
    JSON.stringify({
      type: 'authorized_user',
      client_id: 'fixture',
      client_secret: 'fixture',
      refresh_token: 'fixture'
    })
  )
  // Model the provider's in-place state rewrite and name-or-endpoint release contract.
  await writeFile(
    providerFile,
    `const fs = require('node:fs')
const path = require('node:path')
const args = process.argv.slice(2)
const config = args[args.indexOf('--config') + 1]
const directory = __dirname
const stateFile = path.join(directory, 'assignments.json')
const command = args[4]
const name = args[args.indexOf('-s') + 1]
if (command === 'whoami') {
  const adc = JSON.parse(fs.readFileSync(process.env.GOOGLE_APPLICATION_CREDENTIALS, 'utf8'))
  console.log('Email: ' + (adc.refresh_token === 'fixture' ? 'lab' : 'other') + '@example.test')
} else if (command === 'new') {
  fs.writeFileSync(config, JSON.stringify({ [name]: {
    name, token: 'fixture', url: 'https://runtime.example.test', endpoint: 'assigned-vm',
    token_expires_at: '2099-01-01T00:00:00Z', kernel_id: 'kernel-1', session_id: 'session-1',
    variant: 'GPU', accelerator: 'T4', machine_shape: 'STANDARD', last_execution: null, running: null
  } }))
  fs.writeFileSync(stateFile, JSON.stringify({
    active: ['assigned-vm', 'unrelated-vm'], released: [], targets: []
  }))
  fs.writeFileSync(path.join(directory, 'remote-metrics.json'), '{"checkpoint":"trained","epoch":7}')
} else if (command === 'exec') {
  let input = ''
  process.stdin.setEncoding('utf8').on('data', text => { input += text })
  process.stdin.on('end', () => {
    const fd = fs.openSync(config, 'w')
    fs.writeSync(fd, input)
    console.log('rewrite-started')
    setInterval(() => {}, 1000)
  })
} else if (command === 'download') {
  if (fs.existsSync(path.join(directory, 'truncate-at-download'))) {
    fs.writeFileSync(path.join(directory, 'sessions.json'), '')
  }
  let sessions = {}
  try { sessions = JSON.parse(fs.readFileSync(config, 'utf8')) } catch {}
  const entry = sessions[name]
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
  if (!entry || entry.name !== name || entry.endpoint !== 'assigned-vm' ||
      !state.active.includes(entry.endpoint) || typeof entry.token !== 'string' ||
      typeof entry.url !== 'string') {
    throw new Error('Named session metadata required for download')
  }
  if (path.dirname(config) !== directory) {
    if (process.platform !== 'win32' && (fs.statSync(config).mode & 0o777) !== 0o600) {
      throw new Error('Invalid private recovery metadata')
    }
    if (entry.token_expires_at === null) {
      if (entry.kernel_id !== 'kernel-1') throw new Error('Lost the saved kernel metadata')
      entry.token = 'refreshed-by-provider'
      fs.writeFileSync(config, JSON.stringify({ [name]: entry }))
    }
  }
  const expected = path.join(directory, 'expected-token')
  if (fs.existsSync(expected) && entry.token !== fs.readFileSync(expected, 'utf8')) {
    throw new Error('Stale runtime token cannot download outputs')
  }
  fs.copyFileSync(path.join(directory, 'remote-metrics.json'), args.at(-1))
} else if (command === 'stop') {
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
  let sessions = {}
  try { sessions = JSON.parse(fs.readFileSync(config, 'utf8')) } catch {}
  const endpoint = sessions[name]?.endpoint ?? name
  if (!state.active.includes(endpoint) || fs.existsSync(path.join(directory, 'release-fails'))) {
    process.exitCode = 1
  } else {
    state.active = state.active.filter(value => value !== endpoint)
    state.released.push(endpoint)
    state.targets.push(name)
    fs.writeFileSync(stateFile, JSON.stringify(state))
  }
} else {
  throw new Error('Unexpected fixture command: ' + command)
}
`
  )
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function interruptRewrite(cli: Colab, partial: string) {
  const controller = new AbortController()
  await expect(
    cli(['exec', '-s', session], {
      input: partial,
      signal: controller.signal,
      onOutput: (text) => {
        if (text.includes('rewrite-started')) {
          controller.abort(new Error('Stopped during session rewrite'))
        }
      }
    })
  ).rejects.toThrow('Stopped during session rewrite')
  expect(await readFile(config, 'utf8')).toBe(partial)
}

async function assignments() {
  return JSON.parse(await readFile(path.join(root, 'assignments.json'), 'utf8'))
}

it.each(['', '{"unfinished":'])(
  'releases the assigned VM after killing a state rewrite (%j)',
  async (partial) => {
    await withColab(credentials, config, async (cli) => {
      await cli(['new', '-s', session])
      await interruptRewrite(cli, partial)
      await cli(['stop', '-s', session])
    })
    expect(await assignments()).toEqual({
      active: ['unrelated-vm'],
      released: ['assigned-vm'],
      targets: ['assigned-vm']
    })
  }
)

it('preserves the session-name release path when the provider mapping is intact', async () => {
  await withColab(credentials, config, async (cli) => {
    await cli(['new', '-s', session])
    await cli(['stop', '-s', session])
  })
  expect(await assignments()).toEqual({
    active: ['unrelated-vm'],
    released: ['assigned-vm'],
    targets: [session]
  })
})

it.each([null, '', '{"unfinished":'])(
  'recovers output after interrupted metadata and failed release (%j)',
  async (partial) => {
    const failure = path.join(root, 'release-fails')
    await withColab(credentials, config, async (cli) => {
      await cli(['new', '-s', session])
      await interruptRewrite(cli, '')
      await writeFile(failure, '')
      await expect(cli(['stop', '-s', session])).rejects.toThrow('colab stop failed (1)')
    })
    expect((await assignments()).active).toEqual(['assigned-vm', 'unrelated-vm'])
    expect(JSON.parse(await readFile(`${config}.assignment.json`, 'utf8'))).toMatchObject({
      session,
      endpoint: 'assigned-vm',
      email: 'lab@example.test',
      state: {
        name: session,
        endpoint: 'assigned-vm',
        token: 'fixture',
        url: 'https://runtime.example.test',
        token_expires_at: '2099-01-01T00:00:00Z',
        kernel_id: 'kernel-1',
        session_id: 'session-1'
      }
    })
    if (process.platform !== 'win32') {
      expect((await stat(`${config}.assignment.json`)).mode & 0o777).toBe(0o600)
    }
    await rm(failure)
    await (partial === null ? rm(config) : writeFile(config, partial))
    const output = path.join(root, 'recovered.json')
    await withColab(credentials, config, async (cli) => {
      await cli(['download', '-s', session, '--', 'content/metrics.json', output])
      if (partial === null) {
        await expect(readFile(config)).rejects.toMatchObject({ code: 'ENOENT' })
      } else {
        expect(await readFile(config, 'utf8')).toBe(partial)
      }
      await cli(['stop', '-s', session])
    })
    expect(await readFile(output, 'utf8')).toBe('{"checkpoint":"trained","epoch":7}')
    expect(await assignments()).toEqual({
      active: ['unrelated-vm'],
      released: ['assigned-vm'],
      targets: ['assigned-vm']
    })
  }
)

it('preserves intact current kernel and token metadata instead of restoring a stale snapshot', async () => {
  await withColab(credentials, config, async (cli) => {
    await cli(['new', '-s', session])
    const mapping = JSON.parse(await readFile(config, 'utf8'))
    mapping[session].token = 'current-token'
    mapping[session].kernel_id = 'current-kernel'
    mapping[session].session_id = 'current-session'
    const current = JSON.stringify(mapping)
    await writeFile(config, current)
    await writeFile(path.join(root, 'expected-token'), 'current-token')
    const output = path.join(root, 'current.json')
    await cli(['download', '-s', session, '--', 'content/metrics.json', output])
    expect(await readFile(output, 'utf8')).toBe('{"checkpoint":"trained","epoch":7}')
    expect(await readFile(config, 'utf8')).toBe(current)
    await cli(['stop', '-s', session])
  })
})

it('downloads from a stable mapping when the owner truncates the primary file after inspection', async () => {
  await withColab(credentials, config, async (cli) => {
    await cli(['new', '-s', session])
    await writeFile(path.join(root, 'truncate-at-download'), '')
    const output = path.join(root, 'racing-download.json')
    await cli(['download', '-s', session, '--', 'content/metrics.json', output])
    expect(await readFile(output, 'utf8')).toBe('{"checkpoint":"trained","epoch":7}')
    expect(await readFile(config, 'utf8')).toBe('')
    await cli(['stop', '-s', session])
  })
  expect((await assignments()).released).toEqual(['assigned-vm'])
})

it.each([
  { kernel_id: 7 },
  { token_expires_at: 'incomplete-date' },
  { token_expires_at: '2026-02-30T00:00:00Z' },
  { token_expires_at: '2026-12-08T12:00:00' },
  { token_expires_at: '2026-12-08T24:00:00Z' }
])(
  'recovers invalid optional metadata without replacing the primary file (%j)',
  async (invalid) => {
    await withColab(credentials, config, async (cli) => {
      await cli(['new', '-s', session])
      const mapping = JSON.parse(await readFile(config, 'utf8'))
      Object.assign(mapping[session], invalid)
      const corrupted = JSON.stringify(mapping)
      await writeFile(config, corrupted)
      await writeFile(path.join(root, 'expected-token'), 'refreshed-by-provider')
      const output = path.join(root, 'optional-metadata.json')
      await cli(['download', '-s', session, '--', 'content/metrics.json', output])
      expect(await readFile(output, 'utf8')).toBe('{"checkpoint":"trained","epoch":7}')
      expect(await readFile(config, 'utf8')).toBe(corrupted)
      await cli(['stop', '-s', session])
    })
  }
)

it('refuses a different assignment and keeps its mapping intact', async () => {
  await withColab(credentials, config, async (cli) => {
    await cli(['new', '-s', session])
    const mapping = JSON.parse(await readFile(config, 'utf8'))
    mapping[session].endpoint = 'unrelated-vm'
    const changed = JSON.stringify(mapping)
    await writeFile(config, changed)
    await expect(
      cli(['download', '-s', session, '--', 'content/metrics.json', path.join(root, 'wrong.json')])
    ).rejects.toThrow('different runtime')
    expect(await readFile(config, 'utf8')).toBe(changed)
    await cli(['stop', '-s', session])
  })
  expect(await assignments()).toEqual({
    active: ['unrelated-vm'],
    released: ['assigned-vm'],
    targets: ['assigned-vm']
  })
})

it('binds recovered session metadata to the verified Google account', async () => {
  await withColab(credentials, config, (cli) => cli(['new', '-s', session]))
  await rm(config)
  const original = await readFile(credentials, 'utf8')
  await writeFile(
    credentials,
    original.replace('"refresh_token":"fixture"', '"refresh_token":"other"')
  )
  await expect(
    withColab(credentials, config, (cli) =>
      cli([
        'download',
        '-s',
        session,
        '--',
        'content/metrics.json',
        path.join(root, 'wrong-account.json')
      ])
    )
  ).rejects.toThrow('Restore the original Google account')
  expect((await assignments()).active).toEqual(['assigned-vm', 'unrelated-vm'])
  await writeFile(credentials, original)
  await withColab(credentials, config, (cli) => cli(['stop', '-s', session]))
})
