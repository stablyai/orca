import assert from 'node:assert/strict'
import { join } from 'node:path'
import { runPipelineV2Checks } from '../../../src/main/runtime/pipelines/v2/pipeline-v2-check-runner'

export async function verifyWindowsPipelineChecks(path: string): Promise<void> {
  const run = {
    workspace: {
      id: 'check-workspace',
      instanceId: 'check-instance',
      projectId: 'check-project',
      hostId: 'local' as const,
      path
    },
    checkSnapshot: [
      {
        id: 'green',
        program: process.execPath,
        args: ['-e', 'process.exit(0)'],
        timeoutMs: 10_000
      },
      { id: 'red', program: process.execPath, args: ['-e', 'process.exit(7)'], timeoutMs: 10_000 },
      { id: 'missing', program: join(path, 'missing-check.exe'), args: [], timeoutMs: 10_000 },
      {
        id: 'stopped',
        program: process.execPath,
        args: ['-e', 'setInterval(() => {}, 1000)'],
        timeoutMs: 3_000
      }
    ]
  }
  for (const [id, code, category] of [
    ['green', 0, 'passed'],
    ['red', 7, 'failed']
  ] as const) {
    const outcome = await runPipelineV2Checks(run, [id])
    assert.equal(outcome.process, 'terminated', outcome.body)
    assert.equal(outcome.terminationProof, 'windows_job_empty')
    assert.equal(outcome.category, category)
    assert.equal(outcome.results[0]?.code, code)
  }

  const missing = await runPipelineV2Checks(run, ['missing', 'green'])
  assert.equal(missing.process, 'not_started', missing.body)
  assert.equal(missing.category, 'unknown')
  assert.deepEqual(missing.results, [])

  const prefix = await runPipelineV2Checks(run, ['green', 'missing', 'red'])
  assert.equal(prefix.process, 'terminated', prefix.body)
  assert.equal(prefix.terminationProof, 'windows_job_empty')
  assert.equal(prefix.category, 'unknown')
  assert.deepEqual(
    prefix.results.map((result) => result.id),
    ['green']
  )

  const stopped = await runPipelineV2Checks(run, ['stopped', 'green'])
  assert.equal(stopped.process, 'terminated', stopped.body)
  assert.equal(stopped.terminationProof, 'windows_job_empty')
  assert.equal(stopped.category, 'unknown')
  assert.deepEqual(
    stopped.results.map((result) => result.id),
    ['stopped']
  )
  assert.equal(stopped.results[0]?.timedOut, true)
}
