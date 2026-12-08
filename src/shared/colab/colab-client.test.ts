import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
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
const directory = path.dirname(config)
const stateFile = path.join(directory, 'assignments.json')
const command = args[4]
const name = args[args.indexOf('-s') + 1]
if (command === 'whoami') {
  console.log('Email: lab@example.test')
} else if (command === 'new') {
  fs.writeFileSync(config, JSON.stringify({ [name]: {
    name, token: 'fixture', url: 'https://runtime.example.test', endpoint: 'assigned-vm'
  } }))
  fs.writeFileSync(stateFile, JSON.stringify({
    active: ['assigned-vm', 'unrelated-vm'], released: [], targets: []
  }))
} else if (command === 'exec') {
  let input = ''
  process.stdin.setEncoding('utf8').on('data', text => { input += text })
  process.stdin.on('end', () => {
    const fd = fs.openSync(config, 'w')
    fs.writeSync(fd, input)
    console.log('rewrite-started')
    setInterval(() => {}, 1000)
  })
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

it('retains the endpoint after release failure for a later process with a missing session file', async () => {
  const failure = path.join(root, 'release-fails')
  await withColab(credentials, config, async (cli) => {
    await cli(['new', '-s', session])
    await interruptRewrite(cli, '')
    await writeFile(failure, '')
    await expect(cli(['stop', '-s', session])).rejects.toThrow('colab stop failed (1)')
  })
  expect((await assignments()).active).toEqual(['assigned-vm', 'unrelated-vm'])
  expect(JSON.parse(await readFile(`${config}.assignment.json`, 'utf8'))).toEqual({
    session,
    endpoint: 'assigned-vm'
  })
  await rm(failure)
  await rm(config)
  await withColab(credentials, config, (cli) => cli(['stop', '-s', session]))
  expect(await assignments()).toEqual({
    active: ['unrelated-vm'],
    released: ['assigned-vm'],
    targets: ['assigned-vm']
  })
})
