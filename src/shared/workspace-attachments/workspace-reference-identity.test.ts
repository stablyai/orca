import { describe, expect, it } from 'vitest'
import { WorkspaceAttachmentSchema } from './workspace-attachment-schema'
import {
  normalizeWorkspaceAttachment,
  normalizeWorkspaceAttachments,
  getWorkspaceAttachmentUrlScope
} from './workspace-attachment-normalization'
import { workspaceAttachmentReferenceLabel } from './workspace-attachments'
import {
  matchesWorkspaceReferenceQuery,
  parseWorkspaceReferenceQuery,
  parseWorkspaceReferenceUrl
} from './workspace-reference-identity'

describe('plain link references', () => {
  it('keeps an unknown tracker URL as a link, but not a forge route it cannot name', () => {
    const url = 'https://bugs.example.org/show_bug.cgi?id=42#c3'
    const stored = WorkspaceAttachmentSchema.parse(parseWorkspaceReferenceUrl(url))

    expect(stored).toEqual({
      provider: 'link',
      type: 'issue',
      number: 0,
      url: 'https://bugs.example.org/show_bug.cgi?id=42'
    })
    expect(matchesWorkspaceReferenceQuery(stored, parseWorkspaceReferenceQuery(url))).toBe(true)
    const otherUrl = 'https://bugs.example.org/show_bug.cgi?id=43'
    const other = parseWorkspaceReferenceUrl(otherUrl)
    expect(matchesWorkspaceReferenceQuery(stored, parseWorkspaceReferenceQuery(otherUrl))).toBe(
      false
    )
    expect(normalizeWorkspaceAttachments([stored, other])).toHaveLength(2)
    // GitHub Enterprise and Gitea share this route, so removal by URL must keep matching either.
    expect(() => parseWorkspaceReferenceUrl('https://git.example.org/acme/api/issues/42')).toThrow(
      'Unsupported reference URL'
    )
  })
})

describe('plain link boundaries', () => {
  it('keeps the scheme and trailing slash when matching a tracker destination', () => {
    const url = 'https://tracker.example.org/path/?id=42'
    const link = parseWorkspaceReferenceUrl(url)
    expect(link.url).toBe(url)
    for (const other of [
      'http://tracker.example.org/path/?id=42',
      'https://tracker.example.org/path?id=42'
    ]) {
      expect(matchesWorkspaceReferenceQuery(link, parseWorkspaceReferenceQuery(other))).toBe(false)
      expect(normalizeWorkspaceAttachments([link, parseWorkspaceReferenceUrl(other)])).toHaveLength(
        2
      )
    }
    expect(() => parseWorkspaceReferenceUrl('https://git.example.org/project/-/')).toThrow(
      'Unsupported reference URL'
    )
  })

  it('tells issues apart by hash route, and ignores a comment anchor', () => {
    const issue = 'https://tracker.example.org/app#/issue/42'
    const link = parseWorkspaceReferenceUrl(issue)
    expect(link.url).toBe(issue)
    expect(parseWorkspaceReferenceUrl('https://tracker.example.org/issue/42#note-3').url).toBe(
      'https://tracker.example.org/issue/42'
    )
    expect(matchesWorkspaceReferenceQuery(link, parseWorkspaceReferenceQuery(issue))).toBe(true)
    const other = parseWorkspaceReferenceUrl('https://tracker.example.org/app#/issue/43')
    expect(normalizeWorkspaceAttachments([link, other])).toHaveLength(2)
  })

  it('uses the full query scope and host label without claiming a provider', () => {
    const url = 'https://bugs.example.org:8443/show_bug.cgi?id=42&view=full'
    const link = parseWorkspaceReferenceUrl(url)
    expect(getWorkspaceAttachmentUrlScope(link)).toBe(url)
    expect(workspaceAttachmentReferenceLabel(link)).toBe('bugs.example.org:8443')
    expect(() => parseWorkspaceReferenceUrl(url, 'github')).toThrow()
  })

  it('takes a link only from a host no known tracker serves', () => {
    expect(parseWorkspaceReferenceUrl('https://tracker.example.org/not-a-reference').provider).toBe(
      'link'
    )
    for (const host of ['github.com', 'gitlab.com', 'linear.app', 'codeberg.org']) {
      expect(() => parseWorkspaceReferenceUrl(`https://${host}/not-a-reference`)).toThrow()
    }
  })

  it('reads a stored link only as an issue with a web URL and no number', () => {
    const link = { provider: 'link', type: 'issue', number: 0, url: 'https://bugs.example.org/42' }
    expect(normalizeWorkspaceAttachment(link)).toEqual(link)
    for (const broken of [
      { ...link, type: 'pr' },
      { ...link, number: 1 },
      { ...link, url: undefined },
      { ...link, url: 'javascript:alert(1)' }
    ]) {
      expect(normalizeWorkspaceAttachment(broken)).toBeNull()
      expect(WorkspaceAttachmentSchema.safeParse(broken).success).toBe(false)
    }
  })
})
