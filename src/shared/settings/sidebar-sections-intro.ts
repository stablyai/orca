const defaults = {
  showProjectsSection: true,
  showBotsSection: true,
  showThreadsSection: false
}

type SectionKey = keyof typeof defaults
const sectionKeys = Object.keys(defaults) as SectionKey[]
type Sections = Partial<Record<SectionKey, boolean>>
export type SidebarSectionsIntro =
  | 'new'
  | 'ready'
  | 'dismissed'
  | { version: string }
  | { undo: Sections }
  | 'preview'
  | 'restore'

type Settings = Sections & { sidebarSectionsIntro?: SidebarSectionsIntro }

export function sidebarPreviewActive(
  intro: SidebarSectionsIntro | undefined
): intro is { undo: Sections } {
  return (
    !!intro &&
    typeof intro === 'object' &&
    'undo' in intro &&
    !!intro.undo &&
    typeof intro.undo === 'object'
  )
}

// Consume preview commands at the settings writer so every window edits the same undo record.
export function applySidebarIntroUpdate(current: Settings, patch: Settings): void {
  const saved = current.sidebarSectionsIntro
  const active = sidebarPreviewActive(saved)
  const command = patch.sidebarSectionsIntro
  if (command !== 'preview' && command !== 'restore') {
    if (command !== undefined || !sectionKeys.some((key) => key in patch)) {
      return
    }
    if (!active) {
      // Explicit choices supersede a pending invitation, even when they match defaults.
      if (saved !== 'dismissed') {
        patch.sidebarSectionsIntro = 'dismissed'
      }
      return
    }
  }
  const undo: Sections = {}
  for (const key of sectionKeys) {
    const previous = active ? saved.undo[key] : undefined
    const value = current[key] ?? defaults[key]
    if (command === 'restore') {
      if (typeof previous === 'boolean' && previous !== value) {
        patch[key] = previous
      }
    } else if (patch[key] === undefined) {
      if (typeof previous === 'boolean' && previous !== value) {
        undo[key] = previous
      }
    } else if (command === 'preview' && patch[key] !== (previous ?? value)) {
      undo[key] = previous ?? value
    }
  }
  patch.sidebarSectionsIntro = command === 'restore' ? 'dismissed' : { undo }
}
