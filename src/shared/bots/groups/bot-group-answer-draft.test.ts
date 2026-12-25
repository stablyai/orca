import { expect, it } from 'vitest'
import { botGroupAnswerDraft } from './bot-group-answer-draft'
import { botGroupAudience } from './bot-group-mentions'
import type { BotGroup } from '../bot-group-schema'

const bots = [
  { id: 'bot-alice', name: 'Alice' },
  { id: 'bot-bob', name: 'Bob' },
  { id: 'bot-sage', name: 'Sage Bot' }
]
const group: Pick<BotGroup, 'members' | 'replyMode'> = {
  members: [
    { botId: 'bot-alice', sessionId: 'session-alice' },
    { botId: 'bot-bob', sessionId: 'session-bob' },
    { botId: 'bot-sage', sessionId: 'session-sage' }
  ],
  replyMode: { kind: 'all' }
}

it.each([
  ['Yes', 'Yes'],
  ['Ask @Bob, or @everyone', 'Ask `@Bob`, or `@everyone`'],
  ['@tanstack/react-query@5, @types/node', '`@tanstack/react-query@5`, `@types/node`'],
  ['`@Injectable()` on @Bob', '`@Injectable()` on `@Bob`'],
  ['让 @Bob、@Sage Bot', '让 `@Bob`、`@Sage Bot`'],
  ['(@Bob) or @types/@Sage Bot', '(`@Bob`) or `@types`/`@Sage Bot`'],
  ['(@Injectable())', '(`@Injectable()`)'],
  ['```\ncode\n```@Bob and @everyone', '```\ncode\n````@Bob` and `@everyone`']
])(
  'addresses the answer %j to its asker alone, never to a name it or its quote spells',
  (answer, sent) => {
    const quote = '> Should @Bob review it?\n\n'
    const addressed = botGroupAnswerDraft('bot-alice', `${quote}${answer}`, group, bots)
    expect(addressed).toBe(`@Alice\n\n${quote}${sent}`)
    expect(botGroupAudience(addressed ?? '', group, bots)).toEqual(['bot-alice'])
  }
)

it('refuses an answer to a member that left the room', () => {
  const departed = { ...group, members: group.members.slice(1) }
  expect(botGroupAnswerDraft('bot-alice', 'Yes', departed, bots)).toBe(null)
})
