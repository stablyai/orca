import { expect, it } from 'vitest'
import { planBotTeamReuse, remapTeamGroup } from './bot-team-reuse'

const lead = {
  id: 'lead',
  hostId: 'local',
  projectId: 'project-a',
  name: 'Lead',
  agent: 'codex',
  launch: { model: 'gpt-5', options: { effort: 'high', permissionMode: 'full-access' } },
  chatSessionId: 'private-chat',
  projectSecretGrants: ['private-key'],
  skillProjects: ['private-skills'],
  permissionMode: 'full-access'
} as const
const dev = { ...lead, id: 'dev', name: 'Developer' }
const room = {
  id: 'build',
  hostId: 'local' as const,
  name: 'Build',
  members: [
    { botId: 'dev', sessionId: 'old-dev' },
    { botId: 'lead', sessionId: 'old-lead' }
  ],
  replyMode: { kind: 'bot', botId: 'lead' } as const,
  latest: { text: 'private message', at: 1, authorName: 'Lead' }
}
const input = {
  sourceProjectId: 'project-a',
  targetProjectId: 'project-b',
  prefix: 'New',
  bots: [lead, dev],
  groups: [room]
}

it('copies launch choices but leaves the source project, grants and conversations behind', () => {
  const plan = planBotTeamReuse(input)
  expect(plan.problems).toEqual([])
  expect(plan.bots[0]).toStrictEqual({
    sourceId: 'lead',
    name: 'New · Lead',
    projectId: 'project-b',
    agent: 'codex',
    launch: { model: 'gpt-5', options: { effort: 'high' } }
  })
  const created = new Map([['dev', 'fresh-dev']])
  expect(remapTeamGroup(plan.groups[0], created)).toBeNull()
  created.set('lead', 'dev')
  expect(remapTeamGroup(plan.groups[0], created)).toBeNull()
  created.set('lead', 'fresh-lead')
  expect(remapTeamGroup(plan.groups[0], created)).toStrictEqual({
    name: 'New · Build',
    botIds: ['fresh-dev', 'fresh-lead'],
    replyMode: { kind: 'bot', botId: 'fresh-lead' }
  })
})

it('rejects a chosen room when a member has since moved to a different project', () => {
  const plan = planBotTeamReuse({
    ...input,
    bots: [lead, { ...dev, projectId: 'project-c' }],
    groupIds: ['build']
  })
  expect(plan.bots.map((bot) => bot.sourceId)).toEqual(['lead'])
  expect(plan.groups).toEqual([])
  expect(plan.problems).toEqual([{ kind: 'unknown-selection' }])
})

it('keeps distinct groups with the same name and reserves names only for bots', () => {
  const groups = [
    { ...room, name: 'Lead' },
    { ...room, id: 'second', name: 'Lead' },
    { ...room, id: 'existing', name: 'New · Lead' }
  ]
  const plan = planBotTeamReuse({ ...input, groups, groupIds: ['build', 'second'] })
  expect(plan.problems).toEqual([])
  expect(plan.groups.map(({ sourceId, name }) => [sourceId, name])).toEqual([
    ['build', 'New · Lead'],
    ['second', 'New · Lead']
  ])
  const taken = { ...dev, id: 'other', name: 'new · lead', projectId: 'project-b' }
  expect(planBotTeamReuse({ ...input, groups, bots: [...input.bots, taken] }).problems).toEqual([
    { kind: 'name-taken', name: 'New · Lead' }
  ])
})
