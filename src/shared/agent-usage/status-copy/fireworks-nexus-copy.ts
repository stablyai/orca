import type { UsageCopyTranslate } from './usage-copy-translate'

export function getFireworksNexusStaleTokenMessage(t: UsageCopyTranslate): string {
  return t(
    'auto.components.status.bar.tooltip.fireworksNexus.expired.message',
    'Run `nexus login` in a terminal on the computer running Orca, then retry usage.'
  )
}
