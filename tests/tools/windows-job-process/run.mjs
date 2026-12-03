import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import { build } from 'esbuild'

if (process.platform !== 'win32') {
  throw new Error('The Windows job process fixture requires a Windows host')
}

const require = createRequire(import.meta.url)
const { resolveSpawn } = require('@orca/process-host/spawn-resolution')
if (typeof resolveSpawn !== 'function') {
  throw new Error('Build the process-host package before running the fixture')
}
const {
  ORCAD_WINDOWS_PROCESS_TREE_FILENAME
} = require('../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts')
const root = resolve(import.meta.dirname, '../../..')
const worker = 'windows-job-process-worker-entry'
const fixture = 'job-process-fixture'
const relayArgument = process.argv.slice(2).find((part) => part.startsWith('--relay='))
const relay = relayArgument ? resolve(relayArgument.slice('--relay='.length)) : null
const stagingRoot = relay ? tmpdir() : join(root, '.build')
await mkdir(stagingRoot, { recursive: true })
const scratch = await mkdtemp(join(stagingRoot, 'orca-windows-job-proof-'))
const stale = await mkdtemp(join(tmpdir(), 'orca-windows-job-stale-'))
const env = { ...process.env, NODE_OPTIONS: '', NODE_PATH: '', ORCA_BACKGROUND_LAUNCH: '1' }

async function invoke(label, program, args, timeoutMs, environment = env) {
  const result = await runProcess({ program, args, cwd: scratch, env: environment, timeoutMs })
  if (result.code !== 0 || result.timedOut) {
    throw new Error(
      `${label} failed (${result.code}, timeout=${result.timedOut})\n${result.stdout}\n${result.stderr}`
    )
  }
  console.log(`[windows-job-process] PASS ${label}`)
}

try {
  await build({
    absWorkingDir: root,
    entryPoints: {
      [fixture]: join(import.meta.dirname, `${fixture}.ts`),
      ...(relay ? {} : { [worker]: `src/main/windows/${worker}.ts` })
    },
    outdir: scratch,
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'cjs',
    conditions: ['orca-source']
  })
  if (relay) {
    for (const name of [`${worker}.js`, ORCAD_WINDOWS_PROCESS_TREE_FILENAME]) {
      await copyFile(join(relay, name), join(scratch, name))
    }
  }
  const nested = join(scratch, 'nested-job.exe')
  await invoke(
    'compile the disposable nested-job harness',
    'cl.exe',
    ['/nologo', '/EHsc', '/std:c++20', `/Fe:${nested}`, join(import.meta.dirname, 'nested-job.cc')],
    30_000
  )
  const entry = join(scratch, `${fixture}.js`)
  await invoke(
    'piped launch, shims, parallel pipe isolation, quiescence, barriers and proof loss',
    process.execPath,
    [entry],
    85_000
  )
  const noComSpec = Object.fromEntries(
    Object.entries(env).filter(([key]) => key.toUpperCase() !== 'COMSPEC')
  )
  await invoke(
    'absolute system and explicit batch interpreters',
    process.execPath,
    [entry, 'system-comspec'],
    25_000,
    noComSpec
  )
  await invoke(
    'uppercase ambient batch interpreter',
    process.execPath,
    [entry, 'ambient-comspec'],
    25_000,
    {
      ...noComSpec,
      COMSPEC: nested
    }
  )
  for (const mode of ['compatible', 'refused']) {
    await invoke(`nested job ${mode}`, nested, [mode, process.execPath, entry], 25_000)
  }

  for (const name of [`${fixture}.js`, `${worker}.js`]) {
    await copyFile(join(scratch, name), join(stale, name))
  }
  const stalePackage = join(stale, 'node_modules', '@vscode', 'windows-process-tree')
  await mkdir(stalePackage, { recursive: true })
  await writeFile(
    join(stalePackage, 'index.js'),
    'exports.createKillOnCloseJob = () => {}; exports.openPipedJobV1 = () => {};\n'
  )
  await invoke(
    'stale ABI refuses before execution',
    process.execPath,
    [join(stale, `${fixture}.js`), 'stale'],
    15_000
  )
} finally {
  await Promise.all([
    rm(scratch, { recursive: true, force: true }),
    rm(stale, { recursive: true, force: true })
  ])
}
