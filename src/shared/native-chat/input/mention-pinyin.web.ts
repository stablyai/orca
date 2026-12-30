import { inflateSync, strFromU8 } from 'fflate'

declare const __ORCA_MENTION_PINYIN__: string

// Inflate only the 1024-code-point pages needed by the names in this room.
const pages = typeof __ORCA_MENTION_PINYIN__ === 'string' ? __ORCA_MENTION_PINYIN__.split('.') : []
const decoded: string[][] = []

function decodePage(data: string): string[] {
  const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0))
  return strFromU8(inflateSync(bytes)).split('|')
}

export function mentionPinyin(text: string): string[][] {
  return Array.from(text, (char) => {
    const point = char.codePointAt(0)!
    const page = point >>> 10
    const data = pages[page]
    if (!data) {
      return [char]
    }
    const readings = (decoded[page] ??= decodePage(data))
    return (readings[point & 0x3ff] || char).split(' ')
  })
}
