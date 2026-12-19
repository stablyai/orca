import { beforeAll, describe, expect, it } from 'vitest'
import { DICTATION_LANGUAGES, engineDictationLanguage } from '../models/dictation-language'
import type { DictationTerm } from './dictation-dictionary'
import { createDictationTextPipeline } from './dictation-text-pipeline'
import {
  loadTraditionalChineseConverter,
  type TraditionalChineseConverter
} from './dictation-traditional-chinese'

const whisper = { language: 'multilingual', dictationLanguages: DICTATION_LANGUAGES }
const englishOnly = { language: 'en' }

let toTraditional: TraditionalChineseConverter
beforeAll(async () => {
  toTraditional = await loadTraditionalChineseConverter()
})

function dictate(
  text: string,
  settings: { dictationLanguage: string; uiLocale?: string },
  model: { language: string; dictationLanguages?: readonly string[] } = whisper,
  terms: readonly DictationTerm[] = []
): string {
  const clean = createDictationTextPipeline(
    model,
    { ...settings, removeFillerWords: false },
    terms,
    toTraditional
  )
  return clean ? clean(text) : text
}

describe('Traditional Chinese dictation', () => {
  it('sends the model plain Chinese', () => {
    expect(engineDictationLanguage(whisper, 'zh-Hant')).toBe('zh')
  })

  it.each([
    ['干净', '乾淨'],
    ['干部', '幹部'],
    ['干扰', '干擾'],
    ['皇后', '皇后'],
    ['后来', '後來'],
    ['挽救', '挽救'],
    ['头发', '頭髮'],
    ['发现', '發現'],
    ['台湾的台风', '台灣的颱風'],
    ['这台电脑', '這台電腦'],
    ['软件', '軟體'],
    ['视频', '影片'],
    ['网络', '網路'],
    ['信息', '資訊'],
    ['帮我把这个 worktree 的 setup script 改一下', '幫我把這個 worktree 的 setup script 改一下'],
    [
      '我們今天在臺北討論專案進度，網路上的資訊很多。',
      '我們今天在臺北討論專案進度，網路上的資訊很多。'
    ],
    ['Run pnpm test before you push.', 'Run pnpm test before you push.'],
    // Japanese kanji are not Chinese to convert.
    ['会議の資料を発見しました', '会議の資料を発見しました'],
    ['会議ﾒﾓ', '会議ﾒﾓ'],
    // A middle dot between names is punctuation, not kana.
    ['约翰・史密斯的软件', '約翰・史密斯的軟體']
  ])('writes %s as %s', (heard, written) => {
    expect(dictate(heard, { dictationLanguage: 'zh-Hant' })).toBe(written)
  })

  it.each([
    [{ dictationLanguage: 'auto', uiLocale: 'zh-Hant' }, whisper, '軟體'],
    [{ dictationLanguage: 'auto', uiLocale: 'zh' }, whisper, '软件'],
    [{ dictationLanguage: 'auto', uiLocale: 'en' }, whisper, '软件'],
    [{ dictationLanguage: 'zh', uiLocale: 'zh-Hant' }, whisper, '软件'],
    [{ dictationLanguage: 'ja', uiLocale: 'zh-Hant' }, whisper, '软件'],
    [{ dictationLanguage: 'auto', uiLocale: 'zh-Hant' }, englishOnly, '软件'],
    [{ dictationLanguage: 'zh-Hant' }, { language: 'zh-en' }, '軟體']
  ])('converts only for Traditional Chinese: %o', (settings, model, written) => {
    expect(dictate('软件', settings, model)).toBe(written)
  })

  it.each([
    ['请看合约文件', '請看合約文件'],
    ['这个项目的质量', '這個專案的品質'],
    ['嗯，请看合约文件', '請看合約文件']
  ])('lets the dictionary fix a converted word: %s', (heard, written) => {
    const terms = [
      { term: '文件', heardAs: '檔案' },
      { term: '品質', heardAs: '質量' }
    ]
    const settings = { dictationLanguage: 'zh-Hant', removeFillerWords: true }
    const clean = createDictationTextPipeline(whisper, settings, terms, toTraditional)
    expect(clean?.(heard)).toBe(written)
  })

  it.each([
    [{ term: '品质', heardAs: '质量' }, '这个项目的质量', '這個專案的品質'],
    [{ term: '文件', heardAs: '檔案' }, '请看合约文件', '請看合約文件'],
    [{ term: 'pnpm' }, '用 PNPM 安装', '用 pnpm 安裝']
  ])('writes a dictionary entry in Traditional: %o', (entry, heard, written) => {
    const clean = createDictationTextPipeline(
      whisper,
      { dictationLanguage: 'zh-Hant', removeFillerWords: false },
      [entry],
      toTraditional
    )
    expect(clean?.(heard)).toBe(written)
  })
})
