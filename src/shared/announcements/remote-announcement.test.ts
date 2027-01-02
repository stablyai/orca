import { expect, it } from 'vitest'
import { isAnnouncementForMember } from './announcement-policy'
import { isAnnouncementLive, parseAnnouncementFeed } from './remote-announcement'

const app = { now: Date.parse('2027-01-10T00:00:00Z'), version: '1.5.0', platform: 'darwin' }
const liveIds = (announcements: unknown[]): string[] =>
  (parseAnnouncementFeed({ announcements }) ?? [])
    .filter((announcement) => isAnnouncementLive(announcement, app))
    .map(({ id }) => id)

it('never widens the audience of an entry whose targeting is malformed, and keeps the rest', () => {
  const entry = { title: 'Hello', minVersion: '1.5.0', startsAt: '2027-01-09T00:00:00Z' }
  expect(
    liveIds([
      { ...entry, id: 'bad-version', minVersion: 'latest' },
      { ...entry, id: 'bad-start', startsAt: 'next week' },
      { ...entry, id: 'bad-platforms', platforms: 'win32' },
      { ...entry, id: 'no-version', minVersion: undefined },
      { ...entry, id: 'no-release-date', startsAt: undefined },
      { ...entry, id: 'script-link', action: { label: 'Go', url: 'javascript:alert(1)' } },
      null,
      { ...entry, id: 'newer-design', design: 'hologram' }
    ])
  ).toEqual(['newer-design'])
})

it('applies the schedule, version range and platform', () => {
  const entry = { title: 'Hello', minVersion: '1.5.0', startsAt: '2027-01-09T00:00:00Z' }
  expect(
    liveIds([
      { ...entry, id: 'not-yet', startsAt: '2027-01-11T00:00:00Z' },
      { ...entry, id: 'over', endsAt: '2027-01-10T00:00:00Z' },
      { ...entry, id: 'needs-newer', minVersion: '1.5.1' },
      { ...entry, id: 'already-updated', maxVersion: '1.4.9' },
      { ...entry, id: 'windows-only', platforms: ['win32'] },
      {
        ...entry,
        id: 'match',
        startsAt: '2027-01-09T00:00:00Z',
        endsAt: '2027-01-11T00:00:00Z',
        minVersion: '1.5.0',
        maxVersion: '1.5.0',
        platforms: ['darwin']
      }
    ])
  ).toEqual(['match'])
})

it('distinguishes a missing feed from an empty publication that can be polled again', () => {
  expect(parseAnnouncementFeed({ error: 'Not found' })).toBeNull()
  expect(parseAnnouncementFeed({ announcements: [] })).toEqual([])
})

it('reaches people who were here before the release, not those who installed it', () => {
  const [release] =
    parseAnnouncementFeed({
      announcements: [
        { id: 'release', title: 'Hello', minVersion: '1.5.0', startsAt: '2027-01-09T00:00:00Z' }
      ]
    }) ?? []
  const joined = [Date.parse('2027-01-08T00:00:00Z'), Date.parse('2027-01-10T00:00:00Z'), null]
  expect(joined.map((at) => isAnnouncementForMember(release, at))).toEqual([true, false, false])
})
