import { describe, expect, it } from 'vitest'
import { nativeChatAttachmentPreviewKind } from './native-chat-attachment-preview-kind'

describe('nativeChatAttachmentPreviewKind', () => {
  it('classifies markdown extensions across POSIX, Windows, and uppercase paths', () => {
    expect(nativeChatAttachmentPreviewKind('/tmp/agent-session-attachments/id/notes.md')).toBe(
      'markdown'
    )
    expect(nativeChatAttachmentPreviewKind('/tmp/agent-session-attachments/id/guide.mdx')).toBe(
      'markdown'
    )
    expect(nativeChatAttachmentPreviewKind('C:\\attachments\\id\\README.MARKDOWN')).toBe('markdown')
  })

  it('keeps pasted text, plain text, dotfiles, csv, media, and binary files on their own viewers', () => {
    expect(
      nativeChatAttachmentPreviewKind('/tmp/agent-session-attachments/id/orca-paste-1.txt')
    ).toBe('text')
    expect(nativeChatAttachmentPreviewKind('/tmp/agent-session-attachments/id/log.txt')).toBe(
      'text'
    )
    expect(nativeChatAttachmentPreviewKind('/tmp/agent-session-attachments/id/.md')).toBe('text')
    expect(nativeChatAttachmentPreviewKind('/tmp/agent-session-attachments/id/data.csv')).toBe(
      'csv'
    )
    expect(nativeChatAttachmentPreviewKind('/tmp/agent-session-attachments/id/data.tsv')).toBe(
      'csv'
    )
    expect(nativeChatAttachmentPreviewKind('/tmp/agent-session-attachments/id/image.png')).toBe(
      'image'
    )
    expect(nativeChatAttachmentPreviewKind('/tmp/agent-session-attachments/id/archive.zip')).toBe(
      'none'
    )
    expect(nativeChatAttachmentPreviewKind('/tmp/agent-session-attachments/id/photo.heic')).toBe(
      'none'
    )
  })
})
