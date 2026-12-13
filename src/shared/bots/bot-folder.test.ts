import { describe, expect, it } from 'vitest'
import { makeTestBot } from '../../main/bots/bot.test-fixture'
import { partitionPersistedBots } from '../bot-types'
import { BOT_FOLDER_PATTERN, BotSchema } from './bot-record-schemas'

const record = (folder: string) => JSON.parse(JSON.stringify(makeTestBot({ folder })))

describe('bot folder names', () => {
  it('accepts a home folder renamed to Unicode on disk', () => {
    expect(BotSchema.safeParse(record('沈聽晚-shen-tingwan')).success).toBe(true)
  })

  it('still rejects anything that could read as a path', () => {
    for (const folder of ['../../etc', 'a/b', 'a\\b', '', '-lead', 'trail-', 'a--b', 'a b']) {
      expect(BotSchema.safeParse(record(folder)).success).toBe(false)
    }
    expect(BOT_FOLDER_PATTERN.test('沈聽晚-shen-tingwan')).toBe(true)
    // A decomposed spelling (what macOS writes) loads too; partition NFC-folds it on the next save.
    expect(BOT_FOLDER_PATTERN.test('cafe\u0301')).toBe(true)
    // Scripts open up, separators stay closed: an emoji is still not a folder name.
    expect(BOT_FOLDER_PATTERN.test('🎉')).toBe(false)
  })

  it('keeps a bot a Unicode folder would have dropped, and saves its folder verbatim', () => {
    const { bots, unreadable } = partitionPersistedBots([record('沈聽晚-shen-tingwan')], [])
    expect(unreadable).toEqual([])
    expect(bots).toHaveLength(1)
    expect(bots[0]?.folder).toBe('沈聽晚-shen-tingwan')
  })

  it('NFC-folds a non-NFC folder once, on the next save', () => {
    const [loaded] = partitionPersistedBots([record('cafe\u0301')], []).bots
    expect(loaded?.folder).toBe('café')
    const [reread] = partitionPersistedBots(JSON.parse(JSON.stringify([loaded])), []).bots
    expect(JSON.parse(JSON.stringify(reread)).folder).toBe('café')
    // The folded record is no longer the spelling that was on disk, but it must not land in the
    // unreadable retry either: the next save writes the NFC folder, not a duplicate of the original.
    expect(JSON.stringify(reread)).not.toContain('cafe\u0301')
  })

  it('still loads two records that share a folder, as duplicates are an id matter here', () => {
    // Folders stay unique through `reserveFolder` at create, so loading never has to re-judge them;
    // the tests that pin that call contract rely on two records sharing one folder both loading.
    const dup = record('scout')
    dup.id = 'bot-2'
    const { bots, unreadable } = partitionPersistedBots([record('scout'), dup], [])
    expect(unreadable).toEqual([])
    expect(bots.map((bot) => bot.folder)).toEqual(['scout', 'scout'])
  })

  it('NFC-folded folders compare transparently, so one home cannot be spelled twice apart', () => {
    const twin = record('cafe\u0301')
    twin.id = 'bot-2'
    const [first, second] = partitionPersistedBots([record('café'), twin], []).bots
    expect(first?.folder).toBe('café')
    expect(second?.folder).toBe('café')
  })
})
