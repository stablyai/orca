import { isShellProcess } from '../../process/shell-process-detection'

const LUMO_TITLE_PREFIX = /^(?:(\S+) \| )?(?:[✧✦✶✷✸✱✺] Lumo|Lumo Code) · (?=\S)/

function matchLumoTitlePrefix(title: string): string | null {
  if (!title.includes('Lumo')) {
    return null
  }
  const match = LUMO_TITLE_PREFIX.exec(title)
  return match && (!match[1] || isShellProcess(match[1])) ? match[0] : null
}

export function isLumoTerminalTitle(title: string): boolean {
  return matchLumoTitlePrefix(title) !== null
}

export function getLumoTerminalTitleName(title: string): string | null {
  const prefix = matchLumoTitlePrefix(title)
  return prefix ? title.slice(prefix.length) : null
}

export function normalizeLumoTerminalTitle(title: string): string | null {
  const name = getLumoTerminalTitleName(title)
  return name ? `Lumo Code · ${name}` : null
}
