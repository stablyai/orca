import { expect, it } from 'vitest'
import type { BotResultPlace } from '../bots/connectors/bot-result-places'
import { englishTranslate } from '../i18n/english-translate'
import { botResultsView, matchingPlaces } from './bot-results-choices'

const listed = Array.from({ length: 5 }, (_, at): BotResultPlace => ({
  ref: `telegram:9:-${at}`,
  app: 'telegram',
  name: `Group ${at}`
}))
const view = (channel: string, query: string) =>
  botResultsView({
    target: { botId: 'bot-1', runsIn: 'new', resultsTo: { channel, ref: channel, label: 'Mine' } },
    bot: { name: 'Harbor', linear: null },
    apps: ['telegram'],
    verified: true,
    hasEventThread: false,
    threadReplies: true,
    places: {
      load: () => {},
      loading: false,
      failed: false,
      searching: false,
      searchFailed: false,
      listed,
      found: [],
      typedOnly: false,
      failedApps: [],
      hasMore: false,
      saved: undefined
    },
    query,
    asksIssue: false,
    match: (places, typed) =>
      matchingPlaces(places, typed, (named, words) =>
        named.filter(({ displayName }) => displayName.includes(words))
      ),
    most: 2,
    t: englishTranslate
  })
const ids = ({ sections }: ReturnType<typeof view>) =>
  sections.find(({ key }) => key === 'joined')?.rows.map(({ id }) => id)

it('never hides the saved place or a searched one behind the most rows it lists', () => {
  const cut = view('telegram:9:-4', '')
  expect(ids(cut)).toEqual(['place:telegram:9:-4', 'place:telegram:9:-0', 'place:telegram:9:-1'])
  expect(cut.selectedId).toBe('place:telegram:9:-4')
  expect(cut.sections.find(({ key }) => key === 'joined')?.note).toContain('Not all channels')
  expect(ids(view('telegram:9:-0', ''))).toEqual(['place:telegram:9:-0', 'place:telegram:9:-1'])
  expect(ids(view('telegram:9:-0', 'Group 3'))).toEqual(['place:telegram:9:-3'])
  // A place no list has stays as saved: picking it again changes nothing.
  const [first] = view('telegram:9:-77', '').sections.find(({ key }) => key === 'joined')!.rows
  expect(first).toMatchObject({ id: 'place:telegram:9:-77', title: 'Mine' })
  expect(first).not.toHaveProperty('to')
})
