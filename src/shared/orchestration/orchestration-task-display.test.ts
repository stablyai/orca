import { describe, expect, it } from 'vitest'
import { buildOrchestrationTaskDisplayMetadata } from './orchestration-task-display'

const title = (spec: string) => buildOrchestrationTaskDisplayMetadata({ spec }).taskTitle

describe('task title derived from a spec', () => {
  it('skips a first line only when it is nothing but a local path, on every platform', () => {
    for (const location of [
      'Repo: /',
      'Repo: /workspace',
      'Repo: app (local clone /workspace)',
      'Repo: /workspace/app',
      'Repo: ../app',
      'Repo: "/My Projects/app"',
      'Path: C:\\Users\\jane\\app',
      'Path: \\\\host\\share',
      'Repo: app (local clone "/Users/Jane (work)/app")'
    ]) {
      expect(title(`${location}\nFix login`)).toBe('Fix login')
    }

    for (const line of [
      'Path: /workspace is missing after a restart',
      'Path: traversal bug in the upload endpoint',
      'Project: alpha (fix /api/foo regression)',
      'Compare /api/users with /api/v2/users'
    ]) {
      expect(title(`${line}\nSecond line`)).toBe(line)
    }
  })
})
