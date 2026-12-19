import { describe, expect, it } from 'vitest'
import { BotMemberSchema, type Bot } from '../bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../execution-host/execution-host'
import { ConnectorAccessRequest } from '../connector-bot-access-contract'
import { ConnectorBotSlackMembersResponse } from '../connector-bot-slack-contract'
import { ConnectorLinearMembersResponse } from '../connector-bot-linear-contract'
import { grantAccessRequest } from './bot-access-request'
import {
  connectorPersonName,
  connectorPersonParts,
  personStandingFields
} from './connector-person-name'

const english = { guest: ' (guest)', external: ' (external)' }
const german = { guest: ' (Gast)', external: ' (extern)' }

describe('connectorPersonName', () => {
  it('words the standing in the reader’s language when the cloud sent both', () => {
    const kelvin = {
      id: 'U1',
      name: 'Kelvin (guest)',
      standing: 'guest' as const,
      plainName: 'Kelvin'
    }
    expect(connectorPersonName(kelvin, german)).toBe('Kelvin (Gast)')
    expect(connectorPersonName(kelvin, english)).toBe('Kelvin (guest)')
    expect(
      connectorPersonName(
        { id: 'U2', name: 'Ana (external)', standing: 'external', plainName: 'Ana' },
        german
      )
    ).toBe('Ana (extern)')
  })

  it('shows the stored name as it is when only one half came, or neither (older cloud)', () => {
    expect(
      connectorPersonName({ id: 'U1', name: 'Kelvin (guest)', standing: 'guest' }, german)
    ).toBe('Kelvin (guest)')
    expect(
      connectorPersonName({ id: 'U1', name: 'Kelvin (guest)', plainName: 'Kelvin' }, german)
    ).toBe('Kelvin (guest)')
    expect(connectorPersonName({ id: 'U1', name: 'Kelvin (guest)' }, german)).toBe('Kelvin (guest)')
  })

  it('falls back to the handle, then the id, as the access request did', () => {
    expect(connectorPersonName({ id: 'U1', name: '', handle: 'kelvin' }, english)).toBe('kelvin')
    expect(connectorPersonName({ id: 'U1', name: '' }, english)).toBe('U1')
  })

  it('keeps the pair or neither', () => {
    expect(personStandingFields({ standing: 'guest', plainName: 'Kelvin' })).toEqual({
      standing: 'guest',
      plainName: 'Kelvin'
    })
    expect(personStandingFields({ standing: 'guest' })).toEqual({})
    expect(personStandingFields({ plainName: 'Kelvin' })).toEqual({})
  })
})

describe('standing on the wire and on disk (mixed versions, malformed values)', () => {
  it('keeps a saved person whose standing or plain name is bad, dropping only that field', () => {
    expect(
      BotMemberSchema.parse({
        id: 'U1',
        name: 'Kelvin (guest)',
        standing: 'owner',
        plainName: 'Kelvin'
      })
    ).toEqual({ id: 'U1', name: 'Kelvin (guest)', plainName: 'Kelvin' })
    expect(
      BotMemberSchema.parse({ id: 'U1', name: 'Kelvin (guest)', standing: 'guest', plainName: '' })
    ).toEqual({ id: 'U1', name: 'Kelvin (guest)', standing: 'guest' })
    expect(
      BotMemberSchema.parse({ id: 'U1', name: 'K', standing: 'guest', plainName: 'x'.repeat(201) })
    ).toEqual({ id: 'U1', name: 'K', standing: 'guest' })
  })

  it('reads a person saved before standing existed unchanged', () => {
    expect(BotMemberSchema.parse({ id: 'U1', name: 'Kelvin (guest)' })).toEqual({
      id: 'U1',
      name: 'Kelvin (guest)'
    })
  })

  it('reads a newer cloud’s requester and member lists, and an older one’s', () => {
    const requester = { id: 'U1', name: 'Kelvin (guest)', handle: 'kelvin', detail: '' }
    const base = {
      requestId: 'r1',
      botId: 'b1',
      source: 'slack',
      workspaceId: 'T1',
      workspaceName: 'Acme',
      createdAt: 0,
      expiresAt: 1
    }
    expect(
      ConnectorAccessRequest.parse({
        ...base,
        requester: { ...requester, standing: 'guest', plainName: 'Kelvin' }
      }).requester
    ).toMatchObject({ standing: 'guest', plainName: 'Kelvin' })
    expect(ConnectorAccessRequest.parse({ ...base, requester }).requester).not.toHaveProperty(
      'standing'
    )
    expect(
      ConnectorAccessRequest.parse({ ...base, requester: { ...requester, standing: 7 } }).requester
        .standing
    ).toBeUndefined()
    const slack = ConnectorBotSlackMembersResponse.parse({
      members: [
        { id: 'U1', name: 'Ana (external)', standing: 'external', plainName: 'Ana' },
        { id: 'U2', name: 'Bo', standing: 'nonsense' }
      ],
      complete: true
    })
    expect(slack.members.map((member) => member.standing)).toEqual(['external', undefined])
    const linear = ConnectorLinearMembersResponse.parse({
      members: [{ id: 'L1', name: 'Kai (guest)', standing: 'guest', plainName: 'Kai' }],
      complete: true
    })
    expect(linear.members[0]).toMatchObject({ standing: 'guest', plainName: 'Kai' })
  })
})

describe('grantAccessRequest', () => {
  const bot: Bot = {
    id: 'b1',
    name: 'Scout',
    hostId: LOCAL_EXECUTION_HOST_ID,
    folder: 'scout',
    folderWorkspaceId: 'folder-b1',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: { teamId: 'T1', appId: 'A1' },
    slackApps: [{ teamId: 'T1', appId: 'A1' }],
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 0,
    updatedAt: 0
  }
  const request = (requester: object): ConnectorAccessRequest => ({
    requestId: 'r1',
    botId: 'b1',
    source: 'slack',
    workspaceId: 'T1',
    workspaceName: 'Acme',
    requester: { id: 'U1', name: 'Kelvin (guest)', handle: 'kelvin', detail: '', ...requester },
    createdAt: 0,
    expiresAt: 1
  })

  it('keeps a guest’s standing and plain name with the person it adds', () => {
    const grant = grantAccessRequest(bot, request({ standing: 'guest', plainName: 'Kelvin' }))
    expect(grant).toMatchObject({
      kind: 'add',
      members: [{ id: 'U1', name: 'Kelvin (guest)', standing: 'guest', plainName: 'Kelvin' }]
    })
  })

  it('adds an older cloud’s requester by name alone', () => {
    const grant = grantAccessRequest(bot, request({ standing: 'guest' }))
    expect(grant.kind === 'add' && grant.members[0]).toEqual({
      id: 'U1',
      name: 'Kelvin (guest)',
      source: 'slack',
      workspaceId: 'T1'
    })
  })
})

describe('connectorPersonParts', () => {
  it('splits the name from its label so a one-line row can shorten only the name', () => {
    expect(
      connectorPersonParts(
        { id: 'U1', name: 'Kelvin (guest)', standing: 'guest', plainName: 'Kelvin' },
        german
      )
    ).toEqual({ name: 'Kelvin', label: ' (Gast)' })
  })

  it('has no label for an older cloud’s name, a role or an app', () => {
    expect(connectorPersonParts({ id: 'U1', name: 'Kelvin (guest)' }, german)).toEqual({
      name: 'Kelvin (guest)',
      label: ''
    })
    expect(connectorPersonParts({ id: 'R1', name: '' }, german)).toEqual({ name: 'R1', label: '' })
  })
})
