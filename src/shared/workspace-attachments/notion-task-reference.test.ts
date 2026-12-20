import { describe, expect, it } from 'vitest'
import {
  getWorkspaceAttachmentKey,
  normalizeWorkspaceAttachment
} from './workspace-attachment-normalization'

const task = {
  provider: 'notion',
  type: 'issue',
  number: 0,
  title: 'Synthetic task',
  url: 'https://www.notion.so/synthetic-1'
}

describe('Notion task attachment', () => {
  it('survives persistence by its URL, so two tasks never collide', () => {
    const first = normalizeWorkspaceAttachment(task)
    const second = normalizeWorkspaceAttachment({
      ...task,
      url: 'https://www.notion.so/synthetic-2'
    })
    expect(first?.url).toBe('https://www.notion.so/synthetic-1')
    expect(getWorkspaceAttachmentKey(first!)).not.toBe(getWorkspaceAttachmentKey(second!))
    expect(normalizeWorkspaceAttachment({ ...task, url: undefined })).toBeNull()
  })
})
