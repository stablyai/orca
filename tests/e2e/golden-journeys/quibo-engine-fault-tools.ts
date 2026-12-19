import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args])

// Agents are one JSON file per terminal, so the journey injects a fault by editing that file.
const FAKE_ORCA = `#!/usr/bin/env node
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')
const [group, verb, ...rest] = process.argv.slice(2)
const flags = Object.fromEntries(rest.map((a) => a.replace(/^--/, '').split(/=(.*)/s)))
const git = (repo, ...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' })
const agents = () => fs.readdirSync(ROOT + '/agents').filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(fs.readFileSync(ROOT + '/agents/' + f, 'utf8')))
function launch(worktreeId) {
  const handle = 'term-' + process.pid + '-' + Date.now()
  const agent = { handle, worktreeId, state: 'working', connected: true, updatedAt: Date.now() }
  fs.writeFileSync(ROOT + '/agents/' + handle + '.json', JSON.stringify(agent))
  fs.appendFileSync(ROOT + '/launches', worktreeId + '\\n')
  return { outcome: { handle, paneKey: handle }, worktreeId }
}
let result = {}
if (group === 'terminal' && verb === 'list') {
  result = { truncated: false, terminals: agents().map((a) => ({
    handle: a.handle, worktreeId: a.worktreeId, connected: a.connected,
    lastOutputAt: a.updatedAt, exitCause: a.connected ? null : { kind: 'exit' } })) }
} else if (group === 'worktree' && verb === 'ps') {
  result = { worktrees: agents().map((a) => ({ worktreeId: a.worktreeId, agents: [
    { paneKey: a.handle, state: a.state, updatedAt: a.updatedAt, lastAssistantMessage: 'working' }] })) }
} else if (group === 'worktree' && verb === 'list') {
  const blocks = git(flags.repo.slice(5), 'worktree', 'list', '--porcelain').trim().split('\\n\\n')
  result = { worktrees: blocks.slice(1).map((block) => {
    const path = /^worktree (.*)$/m.exec(block)[1]
    return { id: path, path, branch: (/^branch (.*)$/m.exec(block) || [])[1] || '' }
  }) }
} else if (group === 'worktree' && verb === 'create') {
  const path = ROOT + '/worktrees/' + flags.name
  git(flags.repo.slice(5), 'worktree', 'add', '-b', flags.branch, path)
  result = { worktree: { id: path, path, branch: flags.branch }, launch: launch(path) }
} else if (group === 'agent' && verb === 'launch') {
  result = launch(flags.worktree.replace(/^[a-z]+:/, ''))
}
process.stdout.write(JSON.stringify({ ok: true, result }))
`

const FAKE_GH = `#!/usr/bin/env node
const fs = require('node:fs')
const head = process.argv.find((a) => a.startsWith('--head=')).slice(7)
const file = ROOT + '/prs.json'
const state = (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {})[head]
process.stdout.write(JSON.stringify(state ? [{ number: 7, state }] : []))
`

export type FakeAgent = {
  handle: string
  worktreeId: string
  state: string
  connected: boolean
  updatedAt: number
}

/** A throwaway sandbox: a git repo that looks GitHub-hosted but only ever pushes to a local bare repo. */
export function createSandbox(root: string) {
  const repo = join(root, 'repo')
  const remote = join(root, 'remote.git')
  const bin = join(root, 'bin')
  for (const dir of [
    repo,
    remote,
    bin,
    join(root, 'agents'),
    join(root, 'worktrees'),
    join(root, 'state')
  ]) {
    mkdirSync(dir, { recursive: true })
  }
  git(remote, 'init', '--bare', '--quiet')
  git(repo, 'init', '--quiet', '--initial-branch=main')
  git(
    repo,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.invalid',
    'commit',
    '--quiet',
    '--allow-empty',
    '-m',
    'init'
  )
  git(repo, 'remote', 'add', 'origin', 'https://github.com/quibo-sandbox/sandbox.git')
  git(repo, 'config', 'remote.origin.pushurl', remote)
  for (const [name, source] of [
    ['orca', FAKE_ORCA],
    ['gh', FAKE_GH]
  ]) {
    const script = source.replace('\n', `\nconst ROOT = ${JSON.stringify(root)}\n`)
    writeFileSync(join(bin, name), script, { mode: 0o755 })
  }
  const launches = join(root, 'launches')
  const agents = (): FakeAgent[] =>
    readdirSync(join(root, 'agents')).map((file) =>
      JSON.parse(readFileSync(join(root, 'agents', file), 'utf8'))
    )
  return {
    repo,
    bin,
    orca: join(bin, 'orca'),
    stateDir: join(root, 'state'),
    /** Worktree path of every agent ever started, oldest first. */
    launches: (): string[] =>
      existsSync(launches) ? readFileSync(launches, 'utf8').trim().split('\n') : [],
    agentFor: (branch: string) =>
      agents().find((agent) => agent.worktreeId.endsWith(branch.replaceAll('/', '-'))),
    agents,
    recorded: (handle: string) =>
      readdirSync(join(root, 'state'))
        .filter((file) => file.endsWith('.json'))
        .some((file) => readFileSync(join(root, 'state', file), 'utf8').includes(handle)),
    editAgent(handle: string, patch: Partial<FakeAgent>) {
      const file = join(root, 'agents', `${handle}.json`)
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), ...patch }))
    },
    setPullRequest(branch: string, state: 'OPEN' | 'MERGED') {
      writeFileSync(join(root, 'prs.json'), JSON.stringify({ [branch]: state }))
    }
  }
}

/** Runs the engine in its own process so a test can kill it the way a crash would. */
export async function spawnEngine(root: string, config: object): Promise<ChildProcess> {
  const script = join(root, 'engine-process.cjs')
  const engine = resolve('src/packages/quibo-engine/src/engine.ts')
  writeFileSync(
    script,
    `const { createEngine } = require(${JSON.stringify(engine)})
createEngine(JSON.parse(process.env.FAULT_ENGINE_CONFIG)).start().then(() => process.stdout.write('ready'))`
  )
  const loader = pathToFileURL(createRequire(resolve('package.json')).resolve('tsx')).href
  const child = spawn(process.execPath, ['--import', loader, script], {
    env: { ...process.env, FAULT_ENGINE_CONFIG: JSON.stringify(config) },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let errors = ''
  child.stderr!.on('data', (chunk) => (errors += chunk))
  await new Promise<void>((ready, failed) => {
    child.stdout!.once('data', () => ready())
    child.once('exit', (code) => failed(new Error(`engine process exited ${code}: ${errors}`)))
  })
  return child
}

export async function kill(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return
  }
  const exited = new Promise((done) => child.once('exit', done))
  child.kill('SIGKILL')
  await exited
}
