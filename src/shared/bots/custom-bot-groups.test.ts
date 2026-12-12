import { describe, expect, it } from 'vitest'
import {
  buildGroupedBotSections,
  createDefaultCustomBotGroupsConfig,
  sanitizeCustomBotGroupsConfig,
  type GroupableBotEntryLike
} from './custom-bot-groups'

type TestEntry = GroupableBotEntryLike & { label: string }

const sampleEntries: TestEntry[] = [
  { kind: 'bot', id: 'local:bot-1', bot: { id: 'bot-1', name: '人事' }, label: '人事' },
  { kind: 'bot', id: 'local:bot-2', bot: { id: 'bot-2', name: '造价师' }, label: '造价师' },
  { kind: 'bot', id: 'local:bot-3', bot: { id: 'bot-3', name: 'CAD制图员' }, label: 'CAD制图员' },
  { kind: 'group', id: 'local:room-1', label: '项目沟通群' }
]

describe('custom-bot-groups', () => {
  it('sanitizes invalid raw data safely', () => {
    const config = sanitizeCustomBotGroupsConfig({
      departments: [
        { id: 'dept_mgmt', name: ' 管理部 ', botIds: ['bot-1', 'bot-1', ' '], collapsed: true },
        { id: 'bad', name: '   ', botIds: [] }
      ],
      projects: [
        {
          id: 'proj_a',
          name: '一期项目',
          note: '重点跟进',
          archived: false,
          botIds: ['bot-2', 'CAD制图员']
        },
        { id: 'proj_old', name: '已归档项目', archived: true, botIds: ['bot-3'] }
      ],
      pinnedBotIds: ['bot-1', 'bot-1']
    })

    expect(config.departments).toHaveLength(1)
    expect(config.departments[0]?.name).toBe('管理部')
    expect(config.departments[0]?.botIds).toEqual(['bot-1'])
    expect(config.projects).toHaveLength(2)
    expect(config.pinnedBotIds).toEqual(['bot-1'])
  })

  it('groups bots by department without rendering ungrouped bots or native rooms', () => {
    const config = sanitizeCustomBotGroupsConfig({
      ...createDefaultCustomBotGroupsConfig(),
      pinnedBotIds: ['bot-1'],
      departments: [{ id: 'dept_eng', name: '工程部', botIds: ['bot-2'], collapsed: false }]
    })

    const sections = buildGroupedBotSections(sampleEntries, config, 'departments')
    expect(sections.map((section) => section.key)).toEqual(['pinned', 'dept:dept_eng'])
    expect(sections[0]?.entries.map((entry) => entry.id)).toEqual(['local:bot-1'])
    expect(sections[1]?.entries.map((entry) => entry.id)).toEqual(['local:bot-2'])
  })

  it('allows one bot to belong to multiple active projects, skips archived projects, and omits ungrouped bots', () => {
    const config = sanitizeCustomBotGroupsConfig({
      ...createDefaultCustomBotGroupsConfig(),
      projects: [
        {
          id: 'proj_1',
          name: 'A标段',
          note: '',
          archived: false,
          botIds: ['bot-2', 'CAD制图员'],
          collapsed: false
        },
        {
          id: 'proj_2',
          name: 'B标段',
          note: '',
          archived: false,
          botIds: ['bot-2'],
          collapsed: false
        },
        {
          id: 'proj_3',
          name: '历史项目',
          note: '',
          archived: true,
          botIds: ['bot-1'],
          collapsed: false
        }
      ]
    })

    const sections = buildGroupedBotSections(sampleEntries, config, 'projects')
    expect(sections.map((section) => section.key)).toEqual(['proj:proj_1', 'proj:proj_2'])
    expect(sections[0]?.entries.map((entry) => entry.id)).toEqual(['local:bot-2', 'local:bot-3'])
    expect(sections[1]?.entries.map((entry) => entry.id)).toEqual(['local:bot-2'])
  })

  it('resolves exact bot ids before falling back to bot names', () => {
    const collidingEntries: TestEntry[] = [
      { kind: 'bot', id: 'local:bot-a', bot: { id: 'bot-a', name: 'bot-b' }, label: 'bot-b' },
      { kind: 'bot', id: 'local:bot-b', bot: { id: 'bot-b', name: 'Real B' }, label: 'Real B' }
    ]
    const config = sanitizeCustomBotGroupsConfig({
      ...createDefaultCustomBotGroupsConfig(),
      departments: [{ id: 'dept_id', name: 'ID Priority', botIds: ['bot-b'], collapsed: false }]
    })

    const sections = buildGroupedBotSections(collidingEntries, config, 'departments')
    expect(sections[0]?.entries.map((entry) => entry.id)).toEqual(['local:bot-b'])
  })
})
