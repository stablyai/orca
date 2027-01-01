import { expect, it } from 'vitest'
import { filterAiVaultSessions, type AiVaultSessionFilterState } from './ai-vault-session-filters'
import { aiVaultSessionAt } from './ai-vault-session-test-fixture'

it('orders by the displayed name after a rename without changing stored titles or date order', () => {
  const room = { ...aiVaultSessionAt('/room'), title: 'Zebra task' }
  const chat = { ...aiVaultSessionAt('/chat'), title: 'Beta', updatedAt: '2026-12-02T00:00:00Z' }
  const rows = [room, chat]
  const filters: AiVaultSessionFilterState = {
    query: '',
    agents: ['claude'],
    scope: 'all',
    sort: 'name',
    activeWorktreePaths: [],
    hideEmptySessions: false
  }
  const labels = new Map([[room.id, 'Alpha']])
  const named: AiVaultSessionFilterState = {
    ...filters,
    nameOf: (row) => labels.get(row.id) ?? row.title
  }
  expect(filterAiVaultSessions(rows, named)).toEqual([room, chat])
  expect(filterAiVaultSessions(rows, { ...named, sortDirection: 'desc' })).toEqual([chat, room])
  expect(filterAiVaultSessions(rows, { ...named, sort: 'updated' })).toEqual([chat, room])
  labels.set(chat.id, 'Aardvark')
  expect(filterAiVaultSessions(rows, named)).toEqual([chat, room])
  expect(filterAiVaultSessions(rows, filters)).toEqual([chat, room])
  expect(room.title).toBe('Zebra task')
})
