import { describe, expect, it } from 'vitest'
import {
  TaskGroupApprovalFile,
  TaskGroupArchiveManifest,
  TaskGroupCreate,
  TaskGroupLaunchRequest,
  taskGroupCanonicalJson,
  taskGroupCreateFingerprintInput
} from './task-group-api'

const SHA = 'a'.repeat(64)

const launch = {
  schemaVersion: 1 as const,
  taskId: 'dev-20261218-001',
  template: { name: 'development', version: '1.0.0' },
  groupName: 'dev-20261218-001',
  members: ['DevBot', 'ReviewBot'],
  defaultResponder: 'DevBot',
  taskCard: 'task-card.md',
  approval: 'approval.json'
}

const create = {
  schemaVersion: 1 as const,
  taskId: launch.taskId,
  template: launch.template,
  groupName: launch.groupName,
  botIds: ['bot-dev', 'bot-review'],
  defaultResponderBotId: 'bot-dev',
  taskCardSha256: SHA,
  approval: { approvedBy: 'owner', approvedAt: '2026-12-18T08:00:00.000Z' }
}

describe('task-group canonical JSON', () => {
  it('sorts object keys recursively, omits undefined fields, and nulls undefined array items', () => {
    expect(
      taskGroupCanonicalJson({ z: 1, a: { c: true, b: undefined, a: [undefined, { y: 2, x: 1 }] } })
    ).toBe('{"a":{"a":[null,{"x":1,"y":2}],"c":true},"z":1}')
  })

  it('is independent of object insertion order for the launch fingerprint input', () => {
    const parsed = TaskGroupCreate.parse(create)
    const a = taskGroupCanonicalJson(taskGroupCreateFingerprintInput(parsed))
    const reversed = {
      ...parsed,
      approval: { approvedAt: parsed.approval.approvedAt, approvedBy: parsed.approval.approvedBy }
    }
    expect(taskGroupCanonicalJson(taskGroupCreateFingerprintInput(reversed))).toBe(a)
  })
})

describe('TaskGroupCreate', () => {
  it('accepts a normalized local roster with explicit default responder first', () => {
    const parsed = TaskGroupCreate.parse(create)
    expect(parsed.botIds).toEqual(['bot-dev', 'bot-review'])
    expect(parsed.defaultResponderBotId).toBe('bot-dev')
  })

  it('refuses a default responder that is not botIds[0]', () => {
    expect(
      TaskGroupCreate.safeParse({ ...create, defaultResponderBotId: 'bot-review' }).success
    ).toBe(false)
  })

  it('refuses duplicate members, bad task ids, and non-SHA card digests', () => {
    expect(TaskGroupCreate.safeParse({ ...create, botIds: ['bot-dev', 'bot-dev'] }).success).toBe(
      false
    )
    expect(TaskGroupCreate.safeParse({ ...create, taskId: '../escape' }).success).toBe(false)
    expect(TaskGroupCreate.safeParse({ ...create, taskCardSha256: 'abc' }).success).toBe(false)
  })

  it('has no remote roster or image fields on the create/send schemas', () => {
    expect(Object.keys(TaskGroupCreate.shape)).not.toContain('remoteBots')
    expect(TaskGroupCreate.safeParse({ ...create, remoteBots: [] }).success).toBe(true)
    if (TaskGroupCreate.safeParse({ ...create, remoteBots: [] }).success) {
      expect(
        'remoteBots' in
          (TaskGroupCreate.safeParse({ ...create, remoteBots: [] }) as { data: object }).data
      ).toBe(false)
    }
  })
})

describe('launch request and approval files', () => {
  it('accepts a request whose defaultResponder is a member', () => {
    expect(TaskGroupLaunchRequest.parse(launch)).toMatchObject({ taskId: launch.taskId })
  })

  it('refuses a default responder outside members', () => {
    expect(
      TaskGroupLaunchRequest.safeParse({ ...launch, defaultResponder: 'SomeoneElse' }).success
    ).toBe(false)
  })

  it('requires the approval file to pin task id and 64-hex card hash', () => {
    const approval = {
      schemaVersion: 1 as const,
      kind: 'orca-task-group-approval' as const,
      taskId: launch.taskId,
      taskCardSha256: SHA,
      approvedBy: 'owner',
      approvedAt: '2026-12-18T08:00:00.000Z'
    }
    expect(TaskGroupApprovalFile.parse(approval)).toMatchObject({ taskCardSha256: SHA })
    expect(
      TaskGroupApprovalFile.safeParse({ ...approval, taskCardSha256: 'not-a-digest' }).success
    ).toBe(false)
    expect(TaskGroupApprovalFile.safeParse({ ...approval, approvedAt: 'yesterday' }).success).toBe(
      false
    )
  })
})

describe('archive manifest', () => {
  it('accepts a content-addressed snapshot reference', () => {
    const manifest = {
      schemaVersion: 1 as const,
      kind: 'orca-task-group-archive' as const,
      groupId: 'task-group-0123456789abcdef0123456789abcdef',
      taskId: launch.taskId,
      exportedAt: '2026-12-18T08:10:00.000Z',
      snapshot: { file: 'snapshot.json', bytes: 123, sha256: SHA }
    }
    expect(TaskGroupArchiveManifest.parse(manifest).snapshot.sha256).toBe(SHA)
  })

  it('refuses a zero-byte or non-hex snapshot reference', () => {
    const base = {
      schemaVersion: 1 as const,
      kind: 'orca-task-group-archive' as const,
      groupId: 'g',
      taskId: 't',
      exportedAt: '2026-12-18T08:10:00.000Z',
      snapshot: { file: 'snapshot.json', bytes: 0, sha256: 'xyz' }
    }
    expect(TaskGroupArchiveManifest.safeParse(base).success).toBe(false)
  })
})
