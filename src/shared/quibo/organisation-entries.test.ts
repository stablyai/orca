import { describe, expect, it } from 'vitest'
import { removeOrganisationEntry, saveOrganisationEntry } from './organisation-entries'

const FIRST = {
  name: 'Acme Robotics',
  engineUrl: 'http://127.0.0.1:7001',
  engineTokenFile: '~/.config/acme/token',
  maxConcurrent: 4,
  note: 'kept'
}
const DRAFT = {
  name: 'Birch Studio',
  engineUrl: 'http://127.0.0.1:7002',
  engineTokenFile: '/home/dev/birch.token'
}
const saved = { organisations: JSON.stringify([FIRST]), engineUrl: '' }

const written = (result: ReturnType<typeof saveOrganisationEntry>): unknown =>
  'value' in result ? JSON.parse(result.value) : result

describe('organisation entries', () => {
  it('adds, edits and removes one organisation without changing the others', () => {
    const added = saveOrganisationEntry(saved, DRAFT)
    expect(written(added)).toEqual([FIRST, DRAFT])
    expect(written(saveOrganisationEntry({ ...saved, organisations: [FIRST] }, DRAFT))).toEqual([
      FIRST,
      DRAFT
    ])

    const organisations = 'value' in added ? added.value : ''
    const moved = { ...DRAFT, engineUrl: 'http://127.0.0.1:7003' }
    expect(written(saveOrganisationEntry({ ...saved, organisations }, moved, DRAFT.name))).toEqual([
      FIRST,
      moved
    ])
    expect(JSON.parse(removeOrganisationEntry(organisations, DRAFT.name) ?? '')).toEqual([FIRST])
  })

  it('writes nothing when that would hide or lose a saved organisation', () => {
    const problem = (settings: typeof saved, draft = DRAFT): unknown =>
      written(saveOrganisationEntry(settings, draft))
    expect(problem({ ...saved, organisations: '[{"name": "Acme' })).toEqual({
      problem: 'list-unreadable'
    })
    expect(problem(saved, { ...DRAFT, name: 'acme  robotics' })).toEqual({ problem: 'name-taken' })
    expect(problem(saved, { ...DRAFT, engineUrl: `${FIRST.engineUrl}/` })).toEqual({
      problem: 'address-taken'
    })
    expect(problem({ organisations: '', engineUrl: DRAFT.engineUrl })).toEqual({
      problem: 'address-taken'
    })
    expect(removeOrganisationEntry('not json', FIRST.name)).toBeNull()
  })

  it('refuses a token where only the path of its file belongs', () => {
    expect(
      written(saveOrganisationEntry(saved, { ...DRAFT, engineTokenFile: 'invented-token-value' }))
    ).toEqual({ problem: 'token-file-not-a-path' })
    expect(
      written(saveOrganisationEntry(saved, { ...DRAFT, engineUrl: 'http://me:secret@127.0.0.1:1' }))
    ).toEqual({ problem: 'address-invalid' })
    expect(
      saveOrganisationEntry(saved, { ...DRAFT, engineTokenFile: 'C:\\Users\\dev\\birch.token' })
    ).toHaveProperty('value')
  })
})
