import { fork, type ChildProcess } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from '@stablyai/playwright-test'
import {
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../../../../src/main/daemon/launch/daemon-spawner'
import { createDaemonGenerationRuntime } from './daemon-generation-runtime-fixture'

function fixtureProcess(executable: string, entry: string, args: string[], cwd: string) {
  const process = fork(entry, args, {
    execPath: executable,
    execArgv: [],
    cwd,
    env: {
      ELECTRON_RUN_AS_NODE: '1',
      ORCA_BACKGROUND_LAUNCH: '1',
      HOME: cwd,
      PATH: '/usr/bin:/bin'
    },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc']
  })
  let stderr = ''
  process.stderr?.setEncoding('utf8').on('data', (data: string) => {
    stderr = (stderr + data).slice(-16_384)
  })
  const done = new Promise<number | null>((resolve, reject) => {
    process.once('error', reject)
    process.once('exit', (code) => resolve(code))
  })
  void done.catch(() => {})
  return { process, done, stderr: () => stderr }
}

async function waitForFixture<T>(
  pending: Promise<T>,
  label: string,
  describe: () => string
): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error(`Timed out waiting for ${label}\n\n${describe()}`)),
          15_000
        )
      })
    ])
  } finally {
    clearTimeout(timeout)
  }
}

function logTail(file: string): string {
  try {
    return readFileSync(file, 'utf8').trimEnd().split('\n').slice(-20).join('\n') || '(empty)'
  } catch (error) {
    return `(unreadable: ${error instanceof Error ? error.message : String(error)})`
  }
}

function clientDiagnostics(rootDir: string, stderr: string, messages: unknown[]): string {
  return [
    `client stderr:\n${stderr || '(empty)'}`,
    `client messages: ${JSON.stringify(messages)}`,
    ...[63, 64].map(
      (protocol) =>
        `daemon-v${protocol}.log tail:\n${logTail(path.join(rootDir, `daemon-v${protocol}.log`))}`
    )
  ].join('\n\n')
}

async function stopFixture(process: ChildProcess, done: Promise<number | null>): Promise<void> {
  if (process.exitCode !== null || process.signalCode !== null) {
    return
  }
  process.kill('SIGTERM')
  const force = setTimeout(() => process.kill('SIGKILL'), 5_000)
  try {
    await done.catch(() => {})
  } finally {
    clearTimeout(force)
  }
}

test(
  'unrouted saved terminal survives an unrelated route publication across daemon generations',
  // oxlint-disable-next-line no-empty-pattern -- Playwright test callbacks require object destructuring here.
  async ({}, testInfo) => {
    test.skip(process.platform === 'win32', 'The canary starts in a POSIX PTY shell')
    const fixture = await createDaemonGenerationRuntime(testInfo)
    const children: ReturnType<typeof fixtureProcess>[] = []
    try {
      for (const protocol of [63, 64]) {
        const daemon = fixtureProcess(
          fixture.electronPath,
          fixture.entryPath,
          [
            '--protocol',
            String(protocol),
            '--socket',
            getDaemonSocketPath(fixture.daemonDir, protocol),
            '--token',
            getDaemonTokenPath(fixture.daemonDir, protocol),
            '--log',
            path.join(fixture.rootDir, `daemon-v${protocol}.log`)
          ],
          fixture.rootDir
        )
        children.push(daemon)
        await waitForFixture(
          Promise.race([
            new Promise<void>((resolve) => daemon.process.once('message', () => resolve())),
            daemon.done.then((code) => {
              throw new Error(`Fixture daemon v${protocol} exited (${code}): ${daemon.stderr()}`)
            })
          ]),
          `fixture daemon v${protocol}`,
          () => `daemon stderr:\n${daemon.stderr() || '(empty)'}`
        )
      }
      const client = fixtureProcess(
        fixture.electronPath,
        fixture.unroutedAttachEntryPath,
        [fixture.daemonDir, fixture.rootDir, fixture.canaryPath, process.execPath],
        fixture.rootDir
      )
      children.push(client)
      const messages: unknown[] = []
      const reported = Promise.withResolvers<void>()
      client.process.on('message', (message) => {
        messages.push(message)
        reported.resolve()
      })
      const diagnostics = () => clientDiagnostics(fixture.rootDir, client.stderr(), messages)
      // The client exits on its own after reporting; a refusal exits 1 with the cause on stderr.
      const exitCode = await waitForFixture(
        client.done,
        'stable adoption and canary response',
        diagnostics
      )
      expect(exitCode, diagnostics()).toBe(0)
      // Exit can be observed before the already-sent IPC report is read.
      await waitForFixture(reported.promise, 'the client result report', diagnostics)
      expect(messages, diagnostics()).toEqual([{ type: 'unrouted-attach-proven' }])
    } finally {
      for (const child of children.toReversed()) {
        await stopFixture(child.process, child.done)
      }
      fixture.remove()
    }
  }
)
