import assert from 'node:assert/strict'
import { once } from 'node:events'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { spawnProcess } from '@orca/process-host'
import { runWindowsJobProcess } from '../../../src/main/windows/windows-job-process'

export async function verifyIsolatedPipes(cwd: string): Promise<void> {
  const releaseChecks = join(cwd, 'release-checks')
  const releaseControls = join(cwd, 'release-controls')
  const checkCode = [
    'const fs = require("node:fs");',
    'const gate = process.argv[1];',
    'const timer = setInterval(() => {',
    '  if (!fs.existsSync(gate)) return;',
    '  clearInterval(timer);',
    '  process.stdout.write("isolated stdout");',
    '  process.stderr.write("isolated stderr");',
    '}, 10);'
  ].join('\n')
  const ordinaryCode = [
    'const fs = require("node:fs");',
    'const gate = process.argv[1];',
    'const timer = setInterval(() => { if (fs.existsSync(gate)) process.exit(0); }, 20);',
    'setTimeout(() => clearInterval(timer), 20000);'
  ].join('\n')
  const checks = Promise.all(
    Array.from({ length: 6 }, () =>
      runWindowsJobProcess({
        program: process.execPath,
        args: ['-e', checkCode, releaseChecks],
        cwd,
        timeoutMs: 15_000
      })
    )
  )
  const controls: { child: ReturnType<typeof spawnProcess>; exit: Promise<unknown> }[] = []
  try {
    // Ordinary libuv launches originate in the same PID as the parallel check workers.
    for (let index = 0; index < 16; index++) {
      const child = spawnProcess({
        program: process.execPath,
        args: ['-e', ordinaryCode, releaseControls],
        cwd,
        stdio: 'ignore'
      })
      const exit = once(child, 'exit').catch((error: unknown) => error)
      controls.push({ child, exit })
      assert(child.pid, 'the ordinary control did not start')
      await delay(20)
    }
    await writeFile(releaseChecks, '')
    for (const outcome of await checks) {
      assert.equal(outcome.kind, 'quiescent', JSON.stringify(outcome))
      assert.equal(outcome.proof, 'windows_job_empty')
      assert.equal(outcome.stop, null)
      assert.equal(outcome.result.code, 0)
      assert.equal(outcome.result.stdout, 'isolated stdout')
      assert.equal(outcome.result.stderr, 'isolated stderr')
    }
    for (const { child } of controls) {
      assert.equal(child.exitCode, null, 'a control must outlive the checks and their pipe EOF')
      assert.equal(child.signalCode, null)
    }
  } finally {
    await writeFile(releaseChecks, '')
    await writeFile(releaseControls, '')
    const deadline = setTimeout(() => {
      for (const { child } of controls) {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill()
        }
      }
    }, 2000)
    try {
      await Promise.all([checks, ...controls.map(({ exit }) => exit)])
    } finally {
      clearTimeout(deadline)
    }
  }
}
