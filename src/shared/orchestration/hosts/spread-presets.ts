/** Named spreads (arch §8.5): each is only a selector on the one placement path. */
export const SPREAD_PRESETS: Readonly<Record<string, string>> = {
  /** This coordinator only (it takes light work only). */
  here: 'local',
  /** Fixed servers: VMs and machines joined as class=server. */
  vms: 'class=server',
  /** The Kubernetes pool. */
  k8s: 'pool=k8s',
  /** Every host that matches. */
  all: 'any'
}

/** The selector a --spread value means: a preset's selector, or a selector given as is. */
export function spreadSelector(spread: string): string {
  return SPREAD_PRESETS[spread.trim()] ?? spread.trim()
}
