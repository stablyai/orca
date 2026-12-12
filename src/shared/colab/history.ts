import { errnoCodeOrUnknown } from '../errors/errno-code'
import { randomUUID } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile
} from 'node:fs/promises'
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import lockfile from 'proper-lockfile'
import { atomicJson } from './accounts'
import { withColab } from './colab-client'
import { inputFile, workspacePath } from './workspace-files'

export type RunPhase =
  | 'provisioning'
  | 'uploading'
  | 'training'
  | 'evaluating'
  | 'downloading'
  | 'releasing'
  | 'completed'
  | 'stopped'
  | 'interrupted'
export type ColabRun = {
  id: string
  workspace: string
  email: string
  hardware: string
  scripts: string[]
  outputs: string[]
  phase: RunPhase
  startedAt: string
  updatedAt: string
  artifacts: Record<string, string>
}
export type RunDetail = ColabRun & { log: string }
export type MetricResult = { file: string; source: 'workspace' | 'runtime'; value: unknown }
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const limit = 64 * 1024
const terminalPhases = new Set<RunPhase>(['completed', 'stopped', 'interrupted'])

function recordDir(base: string, id: string) {
  if (!uuid.test(id)) {
    throw new Error('Invalid Colab run ID.')
  }
  return path.join(base, 'history', id)
}

export async function saveRun(base: string, run: ColabRun) {
  const dir = recordDir(base, run.id)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  run.updatedAt = new Date().toISOString()
  await atomicJson(path.join(dir, 'summary.json'), run)
}

export function runLog(base: string, id: string) {
  const file = path.join(recordDir(base, id), 'output.log')
  let tail = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending = Promise.resolve()
  function flush() {
    clearTimeout(timer)
    timer = undefined
    pending = pending.then(async () => {
      const temporary = `${file}.tmp`
      try {
        await writeFile(temporary, tail, { mode: 0o600 })
        await rename(temporary, file)
      } catch {
        process.stderr.write(
          'Could not save the Colab log tail. Live terminal output is still available.\n'
        )
      }
    })
    return pending
  }
  return {
    append(text: string) {
      tail = (tail + text.slice(-limit)).slice(-limit)
      timer ??= setTimeout(flush, 500)
    },
    flush
  }
}

export async function readRun(base: string, id: string, workspace?: string): Promise<ColabRun> {
  const file = path.join(recordDir(base, id), 'summary.json')
  async function readSummary(): Promise<ColabRun> {
    const run: ColabRun = JSON.parse(await readFile(file, 'utf8'))
    if (workspace && run.workspace !== workspace) {
      throw new Error('Run belongs to another workspace.')
    }
    return run
  }
  let run = await readSummary()
  if (!terminalPhases.has(run.phase)) {
    const active = await lockfile.check(path.join(base, id), { realpath: false })
    if (!active) {
      run = await readSummary()
      if (!terminalPhases.has(run.phase)) {
        run.phase = 'interrupted'
      }
    }
  }
  return run
}

export async function listRuns(base: string, workspace?: string): Promise<ColabRun[]> {
  const ids = await readdir(path.join(base, 'history')).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') {
      return []
    }
    throw e
  })
  const runs: ColabRun[] = []
  for (const id of ids.filter((value) => uuid.test(value))) {
    try {
      const run = await readRun(base, id)
      if (!workspace || run.workspace === workspace) {
        runs.push(run)
      }
    } catch (e) {
      if (errnoCodeOrUnknown(e) !== 'ENOENT') {
        throw e
      }
    }
  }
  return runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt))
}

export async function runDetail(base: string, id: string, workspace?: string): Promise<RunDetail> {
  const run = await readRun(base, id, workspace)
  const log = await readFile(path.join(recordDir(base, id), 'output.log'), 'utf8').catch(
    (e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') {
        return ''
      }
      throw e
    }
  )
  return { ...run, log: stripVTControlCharacters(log) }
}

async function readMetric(file: string) {
  const handle = await open(file, 'r')
  try {
    const data = Buffer.alloc(limit + 1)
    let size = 0
    while (size < data.length) {
      const { bytesRead } = await handle.read(data, size, data.length - size, null)
      if (bytesRead === 0) {
        break
      }
      size += bytesRead
    }
    if (size > limit) {
      throw new Error(
        'Metric JSON exceeds 64 KiB. Inspect the downloaded artifact in the workspace.'
      )
    }
    return JSON.parse(data.toString('utf8', 0, size))
  } finally {
    await handle.close()
  }
}

export async function readResult(
  base: string,
  id: string,
  name: string,
  workspace?: string
): Promise<MetricResult> {
  const run = await readRun(base, id, workspace)
  const file = workspacePath(name)
  if (!run.outputs.includes(file) || !file.toLowerCase().endsWith('.json')) {
    throw new Error('Select a declared JSON output.')
  }
  async function fromWorkspace(record: ColabRun): Promise<MetricResult> {
    const resolved = await inputFile(await realpath(record.workspace), record.artifacts[file])
    return { file, source: 'workspace', value: await readMetric(resolved) }
  }
  if (Object.hasOwn(run.artifacts, file)) {
    return fromWorkspace(run)
  }
  if (run.phase === 'completed' || run.phase === 'stopped') {
    throw new Error('This output was not downloaded before the runtime stopped.')
  }
  try {
    return await readRuntimeMetric(base, run, file)
  } catch (error) {
    // Release can publish the artifact and remove the VM while this read is in flight.
    const latest = await readRun(base, id, workspace).catch(() => undefined)
    if (latest && Object.hasOwn(latest.artifacts, file)) {
      return fromWorkspace(latest)
    }
    throw error
  }
}

async function readRuntimeMetric(base: string, run: ColabRun, file: string): Promise<MetricResult> {
  const { id } = run
  const dir = path.join(base, id)
  const state = JSON.parse(await readFile(path.join(dir, 'run.json'), 'utf8'))
  const temp = await mkdtemp(path.join(base, 'inspect-'))
  try {
    return await withColab(
      state.credentials,
      path.join(dir, 'sessions.json'),
      async (cli, email) => {
        if (email.toLowerCase() !== run.email.toLowerCase()) {
          throw new Error('Restore the original Google account to inspect this runtime.')
        }
        const local = path.join(temp, randomUUID())
        await cli(['download', '-s', id, '--', `content/${file}`, local], { capture: true })
        return { file, source: 'runtime', value: await readMetric(local) }
      }
    )
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
