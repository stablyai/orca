// @protected-copy scope=file
// The safety check's words for its flags, on the desktop and the phone.
import type { CopyTranslate } from '../../i18n/english-translate'
import type { BotShareFlag } from './bot-package'
import type { BotShareFlagSpot } from './bot-share-flag-spots'

export function botShareFlagLabel(kind: BotShareFlag['kind'], t: CopyTranslate): string {
  switch (kind) {
    case 'secret':
      return t('bots.share.flag.secret', 'Secret')
    case 'pipe-to-shell':
      return t('bots.share.flag.pipeToShell', 'Runs a downloaded script')
    case 'sudo':
      return t('bots.share.flag.sudo', 'Runs as administrator')
    case 'sends-file':
      return t('bots.share.flag.sendsFile', 'Sends a file')
    case 'hidden-unicode':
      return t('bots.share.flag.hiddenUnicode', 'Hidden characters')
    case 'runnable':
      return t('bots.share.flag.runnable', 'Runnable file')
  }
}

/** The safety check's one-line value: a secret first, then warnings, else nothing. */
export function botShareCheckSummary(spots: readonly BotShareFlagSpot[], t: CopyTranslate): string {
  const secrets = spots.filter((spot) => spot.flag.kind === 'secret').length
  if (secrets > 0) {
    return secrets === 1
      ? t('bots.share.secretFound', '1 secret found')
      : t('bots.share.secretsFound', '{{count}} secrets found', { count: secrets })
  }
  if (spots.length > 0) {
    return spots.length === 1
      ? t('bots.share.oneWarning', '1 warning')
      : t('bots.share.warnings', '{{count}} warnings', { count: spots.length })
  }
  return t('bots.share.nothingFound', 'Nothing found')
}

/** "release-process, line 6": where a flag is, for its row. */
export function botShareFlagWhere(spot: BotShareFlagSpot, t: CopyTranslate): string {
  return spot.flag.line === null
    ? spot.where
    : t('bots.share.whereLine', '{{where}}, line {{line}}', {
        where: spot.where,
        line: spot.flag.line
      })
}

/** The worst flag on the parts whose name starts with `prefix`. */
export function worstBotShareFlag(
  spots: readonly BotShareFlagSpot[],
  prefix: string
): 'secret' | 'warning' | null {
  const flagged = spots.filter((spot) => spot.part?.startsWith(prefix))
  if (flagged.length === 0) {
    return null
  }
  return flagged.some((spot) => spot.flag.kind === 'secret') ? 'secret' : 'warning'
}
