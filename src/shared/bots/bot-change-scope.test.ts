import { expect, it } from 'vitest'
import {
  addBotChange,
  botChangeConcerns,
  botChangeNotice,
  botGroupChangedPosts,
  botGroupRoomNoticeKey,
  botGroupRoomConcerned,
  pendingBotChanges,
  readBotChangeScope,
  type BotChangeScope
} from './bot-change-scope'

// One quiet window's notice, as it leaves the host and as a reader reads it back.
function notice(...changes: BotChangeScope[]): BotChangeScope | undefined {
  const pending = pendingBotChanges()
  changes.forEach((change) => addBotChange(pending, change))
  return readBotChangeScope(JSON.parse(JSON.stringify(botChangeNotice(pending))))
}

const rooms = (scope: BotChangeScope | undefined) =>
  ['room-a', 'room-b', 'room-c'].filter((id) => botGroupRoomConcerned(scope, id))

it('re-reads only the rooms a window named, and every room once a change names none', () => {
  const named = notice(
    { kinds: ['groups'], groupIds: ['room-a'] },
    { kinds: ['groups'], groupIds: ['room-b'] },
    { botIds: ['bot-1'], kinds: ['status'] }
  )
  expect(rooms(named)).toEqual(['room-a', 'room-b'])
  // A groups change that names no room (a roster edit, an older caller) reaches every room.
  expect(rooms(notice({ kinds: ['groups'], groupIds: ['room-a'] }, { kinds: ['groups'] }))).toEqual(
    ['room-a', 'room-b', 'room-c']
  )
  expect(rooms(notice({ kinds: ['groups'] }, { kinds: ['groups'], groupIds: ['room-a'] }))).toEqual(
    ['room-a', 'room-b', 'room-c']
  )
  expect(
    rooms(notice({ kinds: ['groups'], groupIds: [] }, { kinds: ['groups'], groupIds: ['room-a'] }))
  ).toHaveLength(3)
  // A change of every kind, an older host's bare notice, and a kind this build doesn't know all reach
  // every room; another kind alone reaches none.
  expect(rooms(notice({ kinds: ['groups'], groupIds: ['room-a'] }, {}))).toHaveLength(3)
  expect(rooms(undefined)).toHaveLength(3)
  expect(rooms(readBotChangeScope({ kinds: ['future-kind'], groupIds: ['room-a'] }))).toHaveLength(
    3
  )
  expect(rooms(notice({ botIds: ['bot-1'], kinds: ['status'] }))).toEqual([])
})

it('keeps the rooms a notice names when a window reads a notice the bridge already read', () => {
  const bridged = structuredClone(readBotChangeScope({ kinds: ['groups'], groupIds: ['room-a'] }))
  expect(rooms(readBotChangeScope(bridged))).toEqual(['room-a'])
})

it('keeps a saved-post notice local to transcript readers unless the room catalog changed too', () => {
  const saved = {
    kinds: ['groups'],
    groupIds: ['room-a'],
    groupPosts: { 'room-a': ['post-id'] },
    roomPostsOnly: true
  } satisfies BotChangeScope
  const transcript = notice(saved)
  expect(rooms(transcript)).toEqual(['room-a'])
  expect(transcript?.groupPosts).toEqual({ 'room-a': ['post-id'] })
  expect(botChangeConcerns(transcript, { kinds: ['groups'], roomPosts: true })).toBe(true)
  expect(botChangeConcerns(transcript, { kinds: ['groups'] })).toBe(false)
  expect(botChangeConcerns(notice(saved, { kinds: ['groups'] }), { kinds: ['groups'] })).toBe(true)
})

it('keeps a saved post in its JSON room and thread identity', () => {
  const key = botGroupRoomNoticeKey('room-a', 'thread-a')
  const changed = notice({
    kinds: ['groups'],
    groupIds: ['room-a'],
    groupPosts: { [key]: ['post-id'] },
    scopedRoomPosts: true,
    roomPostsOnly: true
  })
  expect(botGroupChangedPosts(changed, 'room-a', 'thread-a')).toEqual({
    ids: ['post-id'],
    recover: false
  })
  expect(botGroupChangedPosts(changed, 'room-a', 'thread-b')).toBeNull()
})

it('bounds changed post IDs and recovers only the overflowed thread', () => {
  const key = botGroupRoomNoticeKey('room-a', 'thread-a')
  const posts = Array.from({ length: 41 }, (_, index) => `post-${index}`)
  const changed = notice({
    kinds: ['groups'],
    groupIds: ['room-a'],
    groupPosts: { [key]: posts },
    scopedRoomPosts: true,
    roomPostsOnly: true
  })
  expect(changed?.groupPosts?.[key]).toHaveLength(40)
  expect(botGroupChangedPosts(changed, 'room-a', 'thread-a')).toMatchObject({ recover: true })
  expect(botGroupChangedPosts(changed, 'room-a', 'thread-b')).toBeNull()
})

it('does not mark a coalesced bot edit as room-post-only', () => {
  const changed = notice(
    { botIds: ['bot-1'], kinds: ['bot'] },
    {
      kinds: ['groups'],
      groupIds: ['room-a'],
      groupPosts: { 'room-a': ['post-id'] },
      scopedRoomPosts: true,
      roomPostsOnly: true
    }
  )
  expect(changed?.roomPostsOnly).toBeUndefined()
})

it('recovers an open transcript for an unscoped room change', () => {
  const changed = botGroupChangedPosts(
    readBotChangeScope({ kinds: ['groups'], groupIds: ['room-a'] }),
    'room-a'
  )
  expect(changed).toEqual({ ids: [], recover: true })
})

it('recovers older loaded posts when a general notice merges with named posts', () => {
  const changed = botGroupChangedPosts(
    readBotChangeScope({
      kinds: ['groups'],
      groupIds: ['room-a'],
      groupPosts: { 'room-a': ['newest-post'] }
    }),
    'room-a'
  )
  expect(changed).toEqual({ ids: ['newest-post'], recover: true })
})
