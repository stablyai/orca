import { describe, expect, it } from 'vitest'
import {
  buildProjectMemberDecisionPrompt,
  hasProjectMemberDecisionTaskSignal,
  parseProjectMemberDecisionReply,
  type ProjectMemberDecisionCandidate
} from './project-member-decision'

const CANDIDATES: ProjectMemberDecisionCandidate[] = [
  { id: 'mem-web', displayName: 'frontend-web', relativePath: 'apps/web', isRequired: true },
  {
    id: 'mem-api',
    displayName: 'billing-api',
    relativePath: 'services/billing',
    description: 'Stripe webhooks and invoices'
  },
  { id: 'mem-infra', displayName: 'terraform-infra', relativePath: 'infra/terraform' }
]

describe('project-member-decision', () => {
  it('detects whether task context has signal', () => {
    expect(hasProjectMemberDecisionTaskSignal({})).toBe(false)
    expect(hasProjectMemberDecisionTaskSignal({ prompt: '   ' })).toBe(false)
    expect(hasProjectMemberDecisionTaskSignal({ workspaceName: 'fix-webhooks' })).toBe(true)
  })

  it('builds XML-delimited decision prompt with escaped content and required flag', () => {
    const prompt = buildProjectMemberDecisionPrompt({
      projectId: 'proj-1',
      projectName: 'Core & <Platform>',
      members: CANDIDATES,
      requiredMemberId: 'mem-web',
      prompt: 'Fix invoice webhook <script>'
    })

    expect(prompt).toContain('<project>Core &amp; &lt;Platform&gt;</project>')
    expect(prompt).toContain('id="mem-web" name="frontend-web" path="apps/web" required="true"')
    expect(prompt).toContain('&lt;script&gt;')
  })

  it('parses fenced JSON decisions, drops unknown IDs, and keeps required member', () => {
    const parsed = parseProjectMemberDecisionReply(
      `<think>picking billing</think>\n\`\`\`json\n{"selectedIds":["mem-api","unknown-id"],"reason":"Touches billing webhook"}\n\`\`\``,
      CANDIDATES,
      'mem-web'
    )

    expect(parsed).toEqual({
      selectedGitMemberIds: ['mem-web', 'mem-api'],
      reason: 'Touches billing webhook'
    })
  })

  it('rejects hallucination-only IDs and malformed text', () => {
    expect(
      parseProjectMemberDecisionReply('{"selectedIds":["ghost"]}', CANDIDATES, 'mem-web')
    ).toBeNull()
    expect(
      parseProjectMemberDecisionReply('{"selectedIds":null,"warnings":[]}', CANDIDATES, 'mem-web')
    ).toBeNull()
    expect(parseProjectMemberDecisionReply('not json', CANDIDATES)).toBeNull()
  })

  it('preserves literal reasoning tags inside valid JSON string values', () => {
    const parsed = parseProjectMemberDecisionReply(
      '{"reason":"Change <think> renderer","selectedIds":["mem-api"]}',
      CANDIDATES,
      'mem-web'
    )

    expect(parsed).toEqual({
      selectedGitMemberIds: ['mem-web', 'mem-api'],
      reason: 'Change <think> renderer'
    })
  })
})
