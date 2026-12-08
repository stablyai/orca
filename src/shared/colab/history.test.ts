import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import lockfile from 'proper-lockfile'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { withColab } from './colab-client'
import { readResult, readRun, saveRun, type ColabRun } from './history'

vi.mock('./colab-client', () => ({ withColab: vi.fn() }))
let base: string
let run: ColabRun
beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-colab-history-')))
  run = {
    id: randomUUID(),
    workspace: path.join(base, 'workspace'),
    email: 'lab@example.test',
    hardware: 'T4',
    scripts: ['train.py'],
    outputs: ['metrics.json'],
    phase: 'releasing',
    startedAt: '2026-12-08T09:00:00.000Z',
    updatedAt: '',
    artifacts: {}
  }
  await mkdir(run.workspace)
  await mkdir(path.join(base, run.id))
  await saveRun(base, run)
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.resetAllMocks()
  await rm(base, { recursive: true, force: true })
})

it('observes completion published between the summary read and the owner lock check', async () => {
  const unlock = await lockfile.lock(path.join(base, run.id), { realpath: false })
  const checking = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const check = lockfile.check
  vi.spyOn(lockfile, 'check').mockImplementationOnce(async (file, options) => {
    checking.resolve()
    await resume.promise
    return check(file, options)
  })
  const reading = readRun(base, run.id, run.workspace)
  await checking.promise
  try {
    await saveRun(base, {
      ...run,
      phase: 'completed',
      artifacts: { 'metrics.json': 'results/metrics.json' }
    })
  } finally {
    await unlock()
    resume.resolve()
  }
  expect(await reading).toMatchObject({
    phase: 'completed',
    artifacts: { 'metrics.json': 'results/metrics.json' }
  })
})

it('still detects an abandoned run and enforces workspace isolation on the refreshed summary', async () => {
  expect((await readRun(base, run.id, run.workspace)).phase).toBe('interrupted')
  const checking = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const check = lockfile.check
  vi.spyOn(lockfile, 'check').mockImplementationOnce(async (file, options) => {
    checking.resolve()
    await resume.promise
    return check(file, options)
  })
  const reading = readRun(base, run.id, run.workspace)
  const rejected = expect(reading).rejects.toThrow('another workspace')
  await checking.promise
  try {
    await saveRun(base, { ...run, workspace: base, phase: 'completed' })
  } finally {
    resume.resolve()
  }
  await rejected
})

it('requires the original Google identity for live metrics and keeps saved metrics readable', async () => {
  const credentials = path.join(base, 'adc.json')
  await writeFile(credentials, JSON.stringify({ email: run.email }))
  await writeFile(path.join(base, run.id, 'run.json'), JSON.stringify({ credentials }))
  vi.mocked(withColab).mockImplementation(async (file, _config, task) => {
    const { email } = JSON.parse(await readFile(file, 'utf8'))
    return task(async (args) => {
      await writeFile(args.at(-1)!, '{"epoch":3}')
      return ''
    }, email)
  })
  expect(await readResult(base, run.id, 'metrics.json', run.workspace)).toEqual({
    file: 'metrics.json',
    source: 'runtime',
    value: { epoch: 3 }
  })
  await writeFile(credentials, '{"email":"other@example.test"}')
  await expect(readResult(base, run.id, 'metrics.json', run.workspace)).rejects.toThrow(
    'original Google account'
  )
  await rm(credentials)
  await expect(readResult(base, run.id, 'metrics.json', run.workspace)).rejects.toMatchObject({
    code: 'ENOENT'
  })
  await writeFile(path.join(run.workspace, 'metrics.json'), '{"epoch":9}')
  await saveRun(base, {
    ...run,
    phase: 'completed',
    artifacts: { 'metrics.json': 'metrics.json' }
  })
  expect(await readResult(base, run.id, 'metrics.json', run.workspace)).toEqual({
    file: 'metrics.json',
    source: 'workspace',
    value: { epoch: 9 }
  })
  await expect(readResult(base, run.id, 'metrics.json', base)).rejects.toThrow('another workspace')
})
