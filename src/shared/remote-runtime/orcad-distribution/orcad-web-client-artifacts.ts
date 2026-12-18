// Erasable-only TypeScript with no imports: Node build scripts load it through type stripping.
/** The paired browser client, the same files the desktop lists in its own web file manifest. */
export const ORCAD_WEB_CLIENT_DIR = 'out/web'
export const ORCAD_WEB_CLIENT_FILES = `${ORCAD_WEB_CLIENT_DIR}/.orca-web-client-files.json`

/** A web client file the server may serve: the page, its assets, no source maps, no escapes. */
export function isWebClientFilePath(file: unknown): file is string {
  return (
    typeof file === 'string' &&
    (file === 'web-index.html' || /^(?:assets|cmaps|standard_fonts|wasm)\//.test(file)) &&
    !file.includes('\\') &&
    !file.includes('\0') &&
    file.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..') &&
    !file.endsWith('.map')
  )
}

/** Slot paths of the web file manifest and every file it lists, unsorted; throws rather than ship a partial client. */
export function orcadWebClientFilenames(filesText: string): string[] {
  const files: unknown = JSON.parse(filesText)
  if (
    !Array.isArray(files) ||
    !files.every(isWebClientFilePath) ||
    new Set(files).size !== files.length ||
    !files.includes('web-index.html')
  ) {
    throw new Error(`${ORCAD_WEB_CLIENT_FILES} is not a valid web client file list`)
  }
  return [ORCAD_WEB_CLIENT_FILES, ...files.map((file) => `${ORCAD_WEB_CLIENT_DIR}/${file}`)]
}
