export type ArtifactAssetRead = {
  documentPath: string
  relativePath: string
  maxBytes: number
}

const types = new Map(
  Object.entries({
    css: 'text/css',
    js: 'text/javascript',
    mjs: 'text/javascript',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    avif: 'image/avif',
    svg: 'image/svg+xml',
    ico: 'image/x-icon',
    ttf: 'font/ttf',
    otf: 'font/otf',
    woff: 'font/woff',
    woff2: 'font/woff2',
    mp4: 'video/mp4',
    webm: 'video/webm',
    ogg: 'audio/ogg',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    vtt: 'text/vtt'
  })
)

export function artifactAssetMime(path: string): string | undefined {
  const parts = path.split('/')
  if (parts.some((name) => !name || /^\.|[\\:%\p{Cc}\p{Cf}]|[. ]$/u.test(name))) {
    return undefined
  }
  const name = parts.at(-1)
  return name?.includes('.') ? types.get(name.split('.').pop()?.toLowerCase() ?? '') : undefined
}
