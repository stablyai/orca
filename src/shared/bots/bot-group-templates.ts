import type { BotTemplateSkill } from './bot-templates'
import { BOT_TEMPLATES, botTemplate } from './bot-templates'
import { BOT_GROUP_TEMPLATES } from './bot-group-template-catalog'

export { BOT_GROUP_TEMPLATES } from './bot-group-template-catalog'

export const BOT_GROUP_TEAM_CATEGORIES = ['product', 'release', 'support', 'personal'] as const
export type BotGroupTeamCategory = (typeof BOT_GROUP_TEAM_CATEGORIES)[number]

export type BotGroupTemplateMember = {
  key: string
  botTemplateId: string
  defaultName: string
  role: string
  required?: boolean
  skills?: readonly BotTemplateSkill[]
}

export type BotGroupTemplateRoom = {
  key: string
  name: string
  purpose: string
}

export type BotGroupTemplate = {
  id: string
  version: number
  name: string
  line: string
  category: BotGroupTeamCategory
  members: readonly BotGroupTemplateMember[]
  rooms: readonly BotGroupTemplateRoom[]
  leadKey: string
  folderHint?: { name: string; parentPath?: readonly string[] }
}

export function botGroupTemplate(id: string, version?: number): BotGroupTemplate | null {
  return (
    BOT_GROUP_TEMPLATES.find(
      (template) => template.id === id && (version === undefined || template.version === version)
    ) ?? null
  )
}

function duplicateValues(values: readonly string[]): string[] {
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const value of values) {
    if (seen.has(value)) {
      duplicates.add(value)
    }
    seen.add(value)
  }
  return [...duplicates]
}

/** Every reason this template cannot make a team, in the order the shapes appear. */
export function botGroupTemplateIssues(template: BotGroupTemplate): string[] {
  const issues: string[] = []
  if (!template.id.trim()) {
    issues.push('Template id is required.')
  }
  if (!template.name.trim()) {
    issues.push('Template name is required.')
  }
  if (!template.line.trim()) {
    issues.push('Template line is required.')
  }
  if (!Number.isInteger(template.version) || template.version < 1) {
    issues.push('Template version must be a positive integer.')
  }
  if (template.members.length < 1 || template.members.length > 32) {
    issues.push('A team template needs 1 to 32 members.')
  }
  if (template.rooms.length < 1 || template.rooms.length > 32) {
    issues.push('A team template needs 1 to 32 rooms.')
  }

  const memberKeys = template.members.map((member) => member.key)
  for (const key of duplicateValues(memberKeys)) {
    issues.push(`Member key “${key}” is used more than once.`)
  }
  for (const member of template.members) {
    if (!member.key.trim()) {
      issues.push('Every member needs a key.')
    }
    if (!member.defaultName.trim()) {
      issues.push(`Member “${member.key}” needs a default name.`)
    }
    if (!member.role.trim()) {
      issues.push(`Member “${member.key}” needs a role.`)
    }
    const source = botTemplate(member.botTemplateId)
    if (!source) {
      issues.push(
        `Member “${member.key}” references unknown bot template “${member.botTemplateId}”.`
      )
    } else {
      for (const skill of member.skills ?? []) {
        if (!source.skills.includes(skill)) {
          issues.push(`Member “${member.key}” uses “${skill}”, which its bot template lacks.`)
        }
      }
    }
  }

  const roomKeys = template.rooms.map((room) => room.key)
  for (const key of duplicateValues(roomKeys)) {
    issues.push(`Room key “${key}” is used more than once.`)
  }
  for (const room of template.rooms) {
    if (!room.key.trim()) {
      issues.push('Every room needs a key.')
    }
    if (!room.name.trim()) {
      issues.push(`Room “${room.key}” needs a name.`)
    }
    if (!room.purpose.trim()) {
      issues.push(`Room “${room.key}” needs a purpose.`)
    }
  }

  const lead = template.members.find((member) => member.key === template.leadKey)
  if (!lead) {
    issues.push('The lead must name one of the members.')
  } else if (lead.required === false) {
    issues.push('The lead must be required.')
  }
  if (!template.members.some((member) => member.required !== false)) {
    issues.push('At least one member must be required.')
  }
  if (template.folderHint && !template.folderHint.name.trim()) {
    issues.push('The folder hint needs a name.')
  }
  return issues
}

export function validateBotGroupTemplate(template: BotGroupTemplate): void {
  const issues = botGroupTemplateIssues(template)
  if (issues.length > 0) {
    throw new Error(issues.join(' '))
  }
}

export function botGroupTemplateCatalogsAreUnique(
  templates: readonly BotGroupTemplate[] = BOT_GROUP_TEMPLATES
): boolean {
  return new Set(templates.map((template) => template.id)).size === templates.length
}

export function knownBotTemplateIds(): ReadonlySet<string> {
  return new Set(BOT_TEMPLATES.map((template) => template.id))
}
