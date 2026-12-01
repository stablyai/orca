import { describe, expect, it } from 'vitest'
import { BOT_TEMPLATES } from './bot-templates'
import {
  BOT_GROUP_TEMPLATES,
  botGroupTemplateCatalogsAreUnique,
  botGroupTemplateIssues,
  validateBotGroupTemplate,
  type BotGroupTemplate
} from './bot-group-templates'

function template(overrides: Partial<BotGroupTemplate> = {}): BotGroupTemplate {
  return {
    id: 'test-team',
    version: 1,
    name: 'Test team',
    line: 'A team for testing.',
    category: 'product',
    members: [
      {
        key: 'lead',
        botTemplateId: 'spec-drafts',
        defaultName: 'Lead',
        role: 'Leads the team.',
        required: true
      },
      {
        key: 'helper',
        botTemplateId: 'pr-review',
        defaultName: 'Helper',
        role: 'Helps the team.',
        required: false
      }
    ],
    rooms: [{ key: 'main', name: 'Main', purpose: 'Coordinate the team.' }],
    leadKey: 'lead',
    ...overrides
  }
}

describe('the built-in team template catalog', () => {
  it('has four valid, uniquely named templates made from existing bot templates', () => {
    expect(BOT_GROUP_TEMPLATES.map((entry) => entry.id)).toEqual([
      'product',
      'release',
      'support',
      'personal'
    ])
    expect(botGroupTemplateCatalogsAreUnique()).toBe(true)
    expect(() => BOT_GROUP_TEMPLATES.forEach(validateBotGroupTemplate)).not.toThrow()

    const botTemplateIds = new Set(BOT_TEMPLATES.map((entry) => entry.id))
    for (const entry of BOT_GROUP_TEMPLATES) {
      expect(entry.members.every((member) => botTemplateIds.has(member.botTemplateId))).toBe(true)
      expect(entry.members.some((member) => member.required !== false)).toBe(true)
      expect(entry.members.find((member) => member.key === entry.leadKey)?.required).not.toBe(false)
    }
  })
})

describe('team template validation', () => {
  it('requires unique member and room keys', () => {
    const issues = botGroupTemplateIssues(
      template({
        members: [
          ...template().members,
          {
            key: 'lead',
            botTemplateId: 'spec-drafts',
            defaultName: 'Second lead',
            role: 'Duplicates a key.'
          }
        ],
        rooms: [template().rooms[0], template().rooms[0]]
      })
    )

    expect(issues).toContain('Member key “lead” is used more than once.')
    expect(issues).toContain('Room key “main” is used more than once.')
  })

  it('requires a required lead that exists', () => {
    expect(
      botGroupTemplateIssues(template({ members: [], rooms: template().rooms, leadKey: 'missing' }))
    ).toContain('The lead must name one of the members.')

    const optionalLead = template({
      members: template().members.map((member) =>
        member.key === 'lead' ? { ...member, required: false } : member
      )
    })
    expect(botGroupTemplateIssues(optionalLead)).toContain('The lead must be required.')
    expect(
      botGroupTemplateIssues(
        template({
          members: template().members.map((member) => ({ ...member, required: false }))
        })
      )
    ).toContain('At least one member must be required.')
  })

  it('rejects unknown bot templates and skills those templates do not have', () => {
    const issues = botGroupTemplateIssues(
      template({
        members: [
          {
            key: 'lead',
            botTemplateId: 'missing-template',
            defaultName: 'Lead',
            role: 'Leads the team.'
          },
          {
            key: 'helper',
            botTemplateId: 'pr-review',
            defaultName: 'Helper',
            role: 'Helps the team.',
            skills: ['release-readiness']
          }
        ]
      })
    )

    expect(issues).toContain('Member “lead” references unknown bot template “missing-template”.')
    expect(issues).toContain(
      'Member “helper” uses “release-readiness”, which its bot template lacks.'
    )
  })

  it('keeps the member count within the group limit', () => {
    const tooMany = Array.from({ length: 33 }, (_, index) => ({
      key: `member-${index}`,
      botTemplateId: 'spec-drafts',
      defaultName: `Member ${index}`,
      role: 'Takes part.'
    }))
    expect(botGroupTemplateIssues(template({ members: tooMany }))).toContain(
      'A team template needs 1 to 32 members.'
    )
  })
})
