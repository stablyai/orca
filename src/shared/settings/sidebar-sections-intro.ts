const sections = [
  ['showProjectsSection', true],
  ['showBotsSection', true],
  ['showThreadsSection', false]
] as const

type SectionKey = (typeof sections)[number][0]
type Sections = Partial<Record<SectionKey, boolean>>
export type SidebarSectionsIntro =
  | 'new'
  | 'ready'
  | 'dismissed'
  | { version: string }
  | { undo: Sections }
  | 'preview'
  | 'restore'
  | 'restore-without-bots'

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
  const restoring = command === 'restore' || command === 'restore-without-bots'
  if (command !== 'preview' && !restoring) {
    if (command !== undefined || !sections.some(([key]) => key in patch)) {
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
  for (const [key, defaultValue] of sections) {
    const previous = active ? saved.undo[key] : undefined
    const value = current[key] ?? defaultValue
    if (restoring) {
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
  if (restoring) {
    // A separate edit may have hidden every section except one enabled by the preview.
    const available = sections.filter(([key]) => key !== 'showBotsSection' || command === 'restore')
    if (!available.some(([key, fallback]) => patch[key] ?? current[key] ?? fallback)) {
      const keep = available.find(([key, fallback]) => current[key] ?? fallback)
      if (keep) {
        delete patch[keep[0]]
      }
    }
  }
  patch.sidebarSectionsIntro = restoring ? 'dismissed' : { undo }
}
