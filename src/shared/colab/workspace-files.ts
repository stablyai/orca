import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'

export function workspacePath(value: string): string {
  if (process.platform !== 'win32' && value.includes('\\')) {
    throw new Error('Colab workspace paths on this host cannot contain a literal backslash.')
  }
  const parts = value.replaceAll('\\', '/').split('/')
  if (
    parts.some(
      (p) =>
        !p ||
        p === '.' ||
        p === '..' ||
        /[<>:"|?*\p{Cc}]/u.test(p) ||
        /[. ]$/.test(p) ||
        /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)
    )
  ) {
    throw new Error(`Expected a relative workspace file path: ${value}`)
  }
  return parts.join('/')
}

export async function inputFile(root: string, relative: string): Promise<string> {
  const file = await realpath(path.join(root, workspacePath(relative)))
  const rel = path.relative(root, file)
  if (path.isAbsolute(rel) || rel.startsWith(`..${path.sep}`) || !(await stat(file)).isFile()) {
    throw new Error(`File must be inside the workspace: ${relative}`)
  }
  return file
}
