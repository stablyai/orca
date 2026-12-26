import { expect, it } from 'vitest'
import { orchestrationMailFixture } from '../orchestration-mail.test-fixture'
import { projectStructuredAgentSessionStatusSummary } from '../view/structured-agent-session-projection'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'

it.each([false, true])(
  'attributes only recorded mail when the next user pastes the identical banner (image: %s)',
  (withImage) => {
    const { blocks: text, from } = orchestrationMailFixture()
    const blocks = withImage ? [...text, { type: 'image-ref' as const, path: 'photo.png' }] : text
    const pasted = {
      itemId: 'paste',
      revision: 1,
      sequence: 2,
      observedAt: 2,
      body: { kind: 'message', role: 'user', blocks }
    } satisfies AgentJournalRenderItem
    const delivered = {
      ...pasted,
      itemId: 'mail',
      sequence: 1,
      observedAt: 1,
      body: { ...pasted.body, from }
    } satisfies AgentJournalRenderItem
    const mail = projectStructuredAgentSessionStatusSummary([delivered])
    expect(mail.mailPreview).toEqual({
      address: 'term_worker',
      name: 'Review worker',
      subject: 'Review complete',
      count: 1
    })
    const copy = projectStructuredAgentSessionStatusSummary([delivered, pasted])
    expect(copy.latestPrompt).toBe(mail.latestPrompt)
    expect(copy.mailPreview).toBeUndefined()
  }
)
