export type TraditionalChineseConverter = {
  (text: string): string
  /** Characters only, keeping the words: Taiwan's tables would turn a term like 文件 into 檔案. */
  characters: (text: string) => string
}

const HAN = /\p{Script=Han}/u
// Kana, halfwidth too, means Japanese, whose kanji the Chinese tables would rewrite; ・ and ー are shared punctuation.
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u

let loading: Promise<TraditionalChineseConverter> | null = null
let loaded: TraditionalChineseConverter | undefined

async function buildConverter(): Promise<TraditionalChineseConverter> {
  const [{ ConverterBuilder }, preset] = await Promise.all([
    import('opencc-js/core'),
    import('opencc-js/preset/cn2t')
  ])
  const converterFor = ConverterBuilder(preset)
  const inTaiwanScript =
    (convert: (text: string) => string) =>
    (text: string): string => {
      if (!HAN.test(text) || KANA.test(text)) {
        return text
      }
      const converted = convert(text)
      // Taiwan writes 台 day to day (台灣, 一台電腦); keep 臺 only where the text already had it.
      return text.includes('臺') ? converted : converted.replaceAll('臺', '台')
    }
  return Object.assign(inTaiwanScript(converterFor({ from: 'cn', to: 'twp' })), {
    characters: inTaiwanScript(converterFor({ from: 'cn', to: 'tw' }))
  })
}

/** Simplified to Taiwan Traditional Chinese with Taiwan's words (软件 → 軟體). Loaded on first use: its tables are about 1 MB. */
export function loadTraditionalChineseConverter(): Promise<TraditionalChineseConverter> {
  loading ??= buildConverter().then(
    (converter) => (loaded = converter),
    (error: unknown) => {
      loading = null
      throw error
    }
  )
  return loading
}

/** The converter once a load has finished, so a start can use it without waiting. */
export function loadedTraditionalChineseConverter(): TraditionalChineseConverter | undefined {
  return loaded
}
