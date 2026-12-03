import assert from 'node:assert/strict'
import { access, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Worker } from 'node:worker_threads'
import { runWindowsJobProcess } from '../../../src/main/windows/windows-job-process'
import type {
  WindowsJobProcessResult,
  WindowsJobStop
} from '../../../src/main/windows/windows-job-process'
import { observeWorkerThreads } from '../../../src/main/worker-threads/worker-thread-spawn'
import { verifyWindowsPipelineChecks } from './pipeline-check-fixture'
import { verifyIsolatedPipes } from './pipe-isolation-fixture'

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false
  )
}

async function until(condition: () => Promise<boolean>, message: string): Promise<void> {
  const deadline = performance.now() + 8_000
  while (!(await condition())) {
    assert(performance.now() < deadline, message)
    await delay(10)
  }
}

function quiescent(outcome: WindowsJobProcessResult, stop: WindowsJobStop | null = null) {
  assert.equal(outcome.kind, 'quiescent', JSON.stringify(outcome))
  assert.equal(outcome.proof, 'windows_job_empty')
  assert.equal(outcome.stop, stop)
  return outcome.result
}

const node = process.execPath

async function verifyPipesAndShims(cwd: string): Promise<void> {
  const args = ['white space', '', 'a"b', 'ends in \\', 'строка', '%NO_EXPAND%&!|']
  const input = Buffer.from('input \0 ß\n'.repeat(30_000))
  const echo = [
    'const chunks = [];',
    'process.stdin.on("data", chunk => chunks.push(chunk));',
    'process.stdin.on("end", () => {',
    'process.stdout.write(JSON.stringify([process.argv.slice(1), process.env.GL2_UNICODE, process.cwd()]));',
    'process.stderr.write(Buffer.concat(chunks)); });'
  ].join('\n')
  const bin = join(cwd, 'quoted bin')
  await mkdir(bin)
  const nodeFile = join(bin, 'gl2-node.exe')
  await copyFile(node, nodeFile)
  const piped = quiescent(
    await runWindowsJobProcess({
      program: 'gl2-node',
      args: ['-e', echo, ...args],
      cwd,
      env: { Path: '"quoted bin"', GL2_UNICODE: 'ß и 漢字' },
      input,
      captureStderrAsBytes: true
    })
  )
  assert.equal(piped.code, 0)
  assert.deepEqual(JSON.parse(piped.stdout), [args, 'ß и 漢字', cwd])
  assert.deepEqual(piped.stderrBytes, input)
  assert.equal(piped.stderr, '')

  const batch = join(cwd, 'check fixture.bat')
  await writeFile(
    batch,
    '@echo off\r\nsetlocal DisableDelayedExpansion\r\necho %~1\r\nexit /b 17\r\n'
  )
  const fallback = quiescent(
    await runWindowsJobProcess({ program: batch, args: ['white space'], cwd })
  )
  assert.equal(fallback.code, 17)
  assert.equal(fallback.stdout.trim(), 'white space')

  const command = 'console.log(JSON.stringify(process.argv.slice(1)))'
  for (const [manager, prefix] of [
    ['npm', '@echo off'],
    ['pnpm', '@SETLOCAL']
  ]) {
    const shim = join(bin, `${manager}-direct.cmd`)
    await writeFile(shim, `${prefix}\r\n"%~dp0gl2-node.exe" %*\r\n`)
    const direct = quiescent(
      await runWindowsJobProcess({
        program: shim,
        args: ['-e', command, ...args],
        cwd,
        env: { ...process.env, ComSpec: join(cwd, 'nonexistent.exe') }
      })
    )
    assert.equal(direct.code, 0)
    assert.deepEqual(JSON.parse(direct.stdout), args)
  }
}

const grandchildSource = [
  'const fs = require("node:fs");',
  'const [armed, gate, mark] = process.argv.slice(1);',
  'const t = setInterval(() => {',
  '  if (fs.existsSync(gate)) { clearInterval(t); fs.writeFileSync(mark, "grandchild completed"); }',
  '}, 20);',
  'fs.writeFileSync(armed, String(process.pid));'
].join('\n')

const childSource = [
  'const { spawn } = require("node:child_process");',
  'const [grandchild, ...args] = process.argv.slice(1);',
  'spawn(process.execPath, ["-e", grandchild, ...args],',
  '  { stdio: "ignore", detached: true, windowsHide: true }).unref();'
].join('\n')

const rootSource = [
  'const fs = require("node:fs");',
  'const { spawn } = require("node:child_process");',
  'const [root, child, ...args] = process.argv.slice(1);',
  'spawn(process.execPath, ["-e", child, ...args],',
  '  { stdio: "ignore", detached: true, windowsHide: true }).unref();',
  'fs.writeFileSync(root, String(process.pid));',
  'console.log("root exited");'
].join('\n')

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ESRCH') {
      return false
    }
    throw error
  }
}

async function verifyTree(cwd: string, interrupt: 'cancel' | 'timeout' | 'lose-worker' | null) {
  const root = join(cwd, 'root')
  const armed = join(cwd, 'armed')
  const gate = join(cwd, 'finish')
  const mark = join(cwd, 'grandchild-result')
  let worker: Worker | undefined
  observeWorkerThreads({
    beforeSpawn() {},
    spawned(launched, role) {
      if (role === 'orca-windows-job-process') {
        worker = launched
      }
    }
  })
  const controller = new AbortController()
  const pending = runWindowsJobProcess({
    program: node,
    args: ['-e', rootSource, root, childSource, grandchildSource, armed, gate, mark],
    cwd,
    timeoutMs: interrupt === 'timeout' ? 6_000 : 15_000,
    signal: controller.signal
  })
  await until(() => exists(armed), 'the job-owned grandchild never ran')
  const rootPid = Number(await readFile(root, 'utf8'))
  await until(async () => !processExists(rootPid), 'the root did not exit before the grandchild')
  if (interrupt === 'cancel') {
    controller.abort()
  } else if (interrupt === 'lose-worker') {
    assert(worker)
    await worker.terminate()
  } else if (interrupt === null) {
    const observation = await Promise.race([pending, delay(300, 'running')])
    assert.equal(observation, 'running', 'root-only completion returned before the grandchild')
    await writeFile(gate, '')
    const result = quiescent(await pending)
    assert.equal(result.code, 0)
    assert.match(result.stdout, /root exited/)
    assert.equal(await readFile(mark, 'utf8'), 'grandchild completed')
    return
  }
  const outcome = await pending
  if (interrupt === 'lose-worker') {
    assert.equal(outcome.kind, 'unknown')
    assert.match(outcome.reason, /^process-worker-/)
    assert.equal('proof' in outcome, false)
  } else {
    const result = quiescent(outcome, interrupt)
    assert.equal(result.code, 0, 'stop must retain the already-exited root code')
    assert.equal(result.timedOut, interrupt === 'timeout')
  }
  const descendant = Number(await readFile(armed, 'utf8'))
  await until(async () => !processExists(descendant), 'job cleanup left the grandchild alive')
  await writeFile(gate, '')
  assert.equal(await exists(mark), false)
}

async function verifyNested(cwd: string, mode: string): Promise<void> {
  const mark = join(cwd, 'nested-execution')
  const outcome = await runWindowsJobProcess({
    program: node,
    args: ['-e', 'require("node:fs").writeFileSync(process.argv[1], "executed")', mark],
    cwd
  })
  if (mode === 'compatible') {
    assert.equal(quiescent(outcome).code, 0)
    assert.equal(await readFile(mark, 'utf8'), 'executed')
  } else if (mode === 'refused') {
    assert.equal(outcome.kind, 'not_started', JSON.stringify(outcome))
    assert.match(outcome.reason, /^(create-handle-parent|create-process-in-job)$/)
    assert.equal(await exists(mark), false)
  } else {
    assert.deepEqual(outcome, {
      kind: 'not_started',
      reason: 'windows-job-addon-unavailable-or-stale'
    })
    assert.equal(await exists(mark), false)
  }
}

async function verifyBatchInterpreters(cwd: string, mode: 'ambient-comspec' | 'system-comspec') {
  const input = join(cwd, 'batch test.bat')
  const interpreter = join(dirname(process.argv[1]), 'nested-job.exe')
  const batchSpec = { program: input, args: ['literal argument'], cwd }
  await writeFile(input, '@echo off\r\necho %~1\r\n')
  // If the runner chooses cwd's cmd.exe, this executable returns 29 instead of running the batch.
  await copyFile(interpreter, join(cwd, 'cmd.exe'))
  if (mode === 'ambient-comspec') {
    const selected = quiescent(await runWindowsJobProcess({ ...batchSpec, env: {} }))
    assert.equal(selected.code, 29)
    assert.equal(selected.stdout.trim(), 'fixture interpreter nested-job.exe')
    return
  }
  assert.equal(process.env.ComSpec, undefined)
  const system = quiescent(await runWindowsJobProcess({ ...batchSpec, env: {} }))
  assert.equal(system.code, 0)
  assert.equal(system.stdout.trim(), 'literal argument')

  const explicit = join(cwd, 'approved fixture interpreter.exe')
  await copyFile(interpreter, explicit)
  await writeFile(join(cwd, 'cmd.exe'), 'this shadow is not executable')
  const selected = quiescent(
    await runWindowsJobProcess({ ...batchSpec, env: { COMSPEC: explicit } })
  )
  assert.equal(selected.code, 29)
  assert.equal(selected.stdout.trim(), 'fixture interpreter approved fixture interpreter.exe')
}

async function main() {
  const mode = process.argv[2]
  const cwd = join(dirname(process.argv[1]), `fixture work 漢 ${mode ?? 'piped'}`)
  await mkdir(cwd)
  if (mode === 'ambient-comspec' || mode === 'system-comspec') {
    await verifyBatchInterpreters(cwd, mode)
    return
  }
  if (mode) {
    await verifyNested(cwd, mode)
    return
  }
  await verifyPipesAndShims(cwd)
  await verifyIsolatedPipes(cwd)
  await verifyWindowsPipelineChecks(cwd)
  for (const mode of [null, 'cancel', 'timeout', 'lose-worker'] as const) {
    const scenario = join(cwd, mode ?? 'natural')
    await mkdir(scenario)
    await verifyTree(scenario, mode)
  }
  const limit = quiescent(
    await runWindowsJobProcess({
      program: node,
      args: ['-e', 'process.stderr.write("x".repeat(16_000)); setInterval(() => {}, 1000);'],
      maxOutputBytes: 32,
      killOnOutputLimit: true
    }),
    'output_limit'
  )
  assert.equal(limit.outputTruncated, true)
  assert.equal(limit.timedOut, false)
  assert.equal(limit.stderr, 'x'.repeat(32))
  const missing = await runWindowsJobProcess({ program: join(cwd, 'nonexistent.exe'), cwd })
  assert.equal(missing.kind, 'not_started')
}

void main().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
