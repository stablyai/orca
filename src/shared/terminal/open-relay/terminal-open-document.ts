import { MEDIA_FILE_MIME_TYPES } from '../../file-preview/media-mime-types'

/** What a paired phone draws natively when a host terminal opens the file; text and code stay on the host. */
export type TerminalOpenDocumentKind = 'image' | 'video' | 'audio' | 'html' | 'svg' | 'pdf'

export type TerminalOpenTool = 'open' | 'xdg-open'

// The hidden `orca` subcommand the shim runs; not a user command, so it has no help entry.
export const TERMINAL_OPEN_RELAY_COMMAND = 'terminal-open-relay'

const IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.ico',
  '.avif'
])
// The most paths one `open` call may announce; a glob over a folder is not a preview request.
export const TERMINAL_OPEN_DOCUMENT_MAX_PATHS = 8

function extensionOf(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? ''
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot).toLowerCase() : ''
}

export function terminalOpenDocumentKind(path: string): TerminalOpenDocumentKind | null {
  const extension = extensionOf(path)
  if (IMAGE_EXTENSIONS.has(extension)) {
    return 'image'
  }
  if (extension === '.svg') {
    return 'svg'
  }
  if (extension === '.pdf') {
    return 'pdf'
  }
  if (extension === '.html' || extension === '.htm') {
    return 'html'
  }
  const media = MEDIA_FILE_MIME_TYPES[extension]
  return media?.startsWith('video/') ? 'video' : media?.startsWith('audio/') ? 'audio' : null
}

// macOS open(1) options that take a value, which is never a file to show.
const MAC_OPEN_VALUE_FLAGS = new Set([
  '-a',
  '-b',
  '-i',
  '-o',
  '-s',
  '-u',
  '--arch',
  '--env',
  '--stdin',
  '--stdout',
  '--stderr'
])
// Options after which the arguments go to the launched app, not to open.
const MAC_OPEN_ARGS_FLAGS = new Set(['--args'])

/**
 * The local file paths an `open`/`xdg-open` call shows, as written (relative paths stay relative).
 * `file:` URLs count as paths; web URLs never do: a loopback URL names the host, and the phone must not
 * open any of them in its own browser.
 */
export function terminalOpenDocumentPaths(
  tool: TerminalOpenTool,
  argv: readonly string[]
): string[] {
  const paths: string[] = []
  let literal = false
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!
    if (tool === 'open' && MAC_OPEN_ARGS_FLAGS.has(arg)) {
      break
    }
    if (!literal && tool === 'open') {
      if (arg === '--') {
        literal = true
        continue
      }
      if (MAC_OPEN_VALUE_FLAGS.has(arg)) {
        index += 1
        continue
      }
      if (arg.startsWith('-')) {
        continue
      }
    } else if (!literal && arg.startsWith('-')) {
      // xdg-open takes no file after an option (--help, --manual, --version).
      return []
    }
    const path = localPathOf(arg)
    if (path !== null) {
      paths.push(path)
    }
  }
  return paths.slice(0, TERMINAL_OPEN_DOCUMENT_MAX_PATHS)
}

function localPathOf(arg: string): string | null {
  if (arg.length === 0) {
    return null
  }
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(arg)?.[1]?.toLowerCase()
  if (scheme === undefined || /^[a-z]$/i.test(scheme)) {
    return arg
  }
  if (scheme !== 'file') {
    return null
  }
  try {
    const url = new URL(arg)
    // A file URL naming another machine is not this host's file.
    if (url.hostname !== '' && url.hostname !== 'localhost') {
      return null
    }
    return decodeURIComponent(url.pathname)
  } catch {
    return null
  }
}
