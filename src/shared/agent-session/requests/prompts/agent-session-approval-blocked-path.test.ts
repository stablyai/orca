import { describe, expect, it } from 'vitest'
import { approvalBlockedPathToShow } from './agent-session-approval-blocked-path'

describe('approvalBlockedPathToShow', () => {
  it.each([
    ['/etc/passwd', 'Read', '{"file_path":"/workspace/project/etc/passwd"}'],
    ['/.env', 'Bash', '{"command":"cat /workspace/.env"}'],
    ['\\Users\\alice', 'Read', '{"path":"C:\\\\Users\\\\alice"}'],
    ['C:\\Users\\alice', 'Read', '{"path":"D:\\\\backup\\\\C:\\\\Users\\\\alice"}'],
    ['/etc/passwd', 'Bash', '{"command":"cat /etc/passwd,v"}']
  ])('shows %s when the card only draws it inside a longer path', (path, toolName, detail) => {
    expect(approvalBlockedPathToShow({ blockedPath: path, toolName, detail })).toBe(path)
  })
})
