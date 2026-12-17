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

function isLumoInputWait(title: string): boolean {
  return title.includes('✱') && matchLumoTitlePrefix(title)?.endsWith('✱ Lumo · ') === true
}

export function lumoInputWaitChange(
  previousTitle: string | undefined,
  title: string
): 'waiting' | 'working' | null {
  const waiting = isLumoInputWait(title)
  if (waiting === isLumoInputWait(previousTitle ?? '')) {
    return null
  }
  if (waiting) {
    return 'waiting'
  }
  return isLumoTerminalTitle(title) ? 'working' : null
}

export function getLumoTerminalTitleName(title: string): string | null {
  const prefix = matchLumoTitlePrefix(title)
  return prefix ? title.slice(prefix.length) : null
}

export function normalizeLumoTerminalTitle(title: string): string | null {
  const name = getLumoTerminalTitleName(title)
  return name ? `Lumo Code · ${name}` : null
}
