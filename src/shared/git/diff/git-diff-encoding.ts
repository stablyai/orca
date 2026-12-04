export const GIT_DIFF_ENCODINGS = [
  'utf8',
  'utf16le',
  'utf16be',
  'gbk',
  'gb18030',
  'gb2312',
  'cp950',
  'big5hkscs',
  'shiftjis',
  'eucjp',
  'euckr',
  'windows1250',
  'windows1251',
  'windows1252',
  'windows1253',
  'windows1254',
  'windows1255',
  'windows1256',
  'windows1257',
  'windows1258',
  'windows874',
  'iso88591',
  'iso88592',
  'iso88593',
  'iso88594',
  'iso88595',
  'iso88596',
  'iso88597',
  'iso88598',
  'iso88599',
  'iso885910',
  'iso885911',
  'iso885913',
  'iso885914',
  'iso885915',
  'iso885916',
  'macroman',
  'cp437',
  'cp850',
  'cp852',
  'cp857',
  'cp865',
  'cp866',
  'cp1125',
  'koi8r',
  'koi8u',
  'koi8ru',
  'koi8t'
] as const

export type GitDiffEncoding = (typeof GIT_DIFF_ENCODINGS)[number]

export type GitDiffPreviewEncoding = 'gb18030'

export type GitDiffEncodingOptions = {
  previewEncoding?: GitDiffPreviewEncoding
  fileEncoding?: GitDiffEncoding
  guessFileEncoding?: boolean
}

export function getGitDiffEncodingOptions(
  fileEncoding: unknown,
  guessFileEncoding: unknown,
  previewEncoding?: unknown
): GitDiffEncodingOptions {
  if (previewEncoding === 'gb18030') {
    return { previewEncoding }
  }
  const encoding = GIT_DIFF_ENCODINGS.find((candidate) => candidate === fileEncoding)
  const explicitEncoding = encoding === 'utf8' ? undefined : encoding
  return {
    ...(explicitEncoding ? { fileEncoding: explicitEncoding } : {}),
    guessFileEncoding: guessFileEncoding !== false
  }
}

export function gitDiffEncodingKey(options: GitDiffEncodingOptions): string {
  if (options.previewEncoding) {
    return `preview:${options.previewEncoding}`
  }
  return `${options.fileEncoding ?? 'utf8'}:${options.guessFileEncoding !== false}`
}
