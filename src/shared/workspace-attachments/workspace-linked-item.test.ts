import { describe, expect, it } from 'vitest'
import {
  normalizeWorkspaceAttachment,
  normalizeWorkspaceAttachments
} from './workspace-attachment-normalization'
import { normalizeWorkspaceLinkedItem } from './workspace-linked-item'

describe("It's a Plan linked items", () => {
  it("keeps an It's a Plan linked item", () => {
    const item = {
      provider: 'itsaplan',
      type: 'issue',
      number: 42,
      title: 'ENG-42 Fix login',
      url: 'https://plan.example.com/issue/678'
    }

    expect(normalizeWorkspaceLinkedItem(item)).toEqual(item)
  })

  it("keeps an It's a Plan attachment", () => {
    const attachment = {
      provider: 'itsaplan',
      type: 'issue',
      number: 42,
      identifier: 'ENG-42',
      title: 'Fix login',
      url: 'https://plan.example.com/issue/678'
    }

    expect(normalizeWorkspaceAttachment(attachment)).toEqual(attachment)
  })
  it('keeps same-numbered issues from different projects apart and collapses repeats', () => {
    const issue = (identifier: string, id: number) => ({
      provider: 'itsaplan',
      type: 'issue',
      number: 1,
      identifier,
      url: `https://plan.example.com/issue/${id}`
    })

    expect(
      normalizeWorkspaceAttachments([issue('A-1', 101), issue('B-1', 202), issue('A-1', 101)]).map(
        (item) => item.identifier
      )
    ).toEqual(['A-1', 'B-1'])
  })
})
