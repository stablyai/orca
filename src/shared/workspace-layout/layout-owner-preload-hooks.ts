// Leaf registry so startup/test harnesses can trigger preloading for whichever layout-owner slots were imported.

type LayoutOwnerPreloader = () => Promise<unknown>

const preloaders = new Set<LayoutOwnerPreloader>()

export function registerLayoutOwnerPreloader(preload: LayoutOwnerPreloader): void {
  preloaders.add(preload)
}

export async function preloadRegisteredLayoutOwners(): Promise<void> {
  if (preloaders.size === 0) {
    return
  }
  await Promise.all([...preloaders].map((preload) => preload()))
}
