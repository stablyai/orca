import { polyphonic } from 'pinyin-pro'

export function mentionPinyin(text: string): string[][] {
  return polyphonic(text, { type: 'array', toneType: 'none', v: true })
}
