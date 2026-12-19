export type TraditionalChineseConverter = (text: string) => string

const HAN = /\p{Script=Han}/u
// Kana means Japanese, whose kanji the Chinese tables would rewrite.
const KANA = /[\u3040-\u30ff]/u

let loading: Promise<TraditionalChineseConverter> | null = null

async function buildConverter(): Promise<TraditionalChineseConverter> {
  const [{ ConverterBuilder }, preset] = await Promise.all([
    import('opencc-js/core'),
    import('opencc-js/preset/cn2t')
  ])
  const toTaiwan = ConverterBuilder(preset)({ from: 'cn', to: 'twp' })
  return (text) => {
    if (!HAN.test(text) || KANA.test(text)) {
      return text
    }
    const converted = toTaiwan(text)
    // Taiwan writes 台 day to day (台灣, 一台電腦); keep 臺 only where the text already had it.
    return text.includes('臺') ? converted : converted.replaceAll('臺', '台')
  }
}

/** Simplified to Taiwan Traditional Chinese with Taiwan's words (软件 → 軟體). Loaded on first use: its tables are about 1 MB. */
export function loadTraditionalChineseConverter(): Promise<TraditionalChineseConverter> {
  loading ??= buildConverter().catch((error: unknown) => {
    loading = null
    throw error
  })
  return loading
}
