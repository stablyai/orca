import type { ContextualTour } from './contextual-tours'

const LIST = '[data-sidebar-layout="unified"] [data-sidebar-projects-list]'
const ACTIVE_ROW = `${LIST} [data-worktree-card-active="primary"]`

/** Opens on a new user's start page, else gets priority over the split tour at the first agent row. */
export const UNIFIED_SIDEBAR_TOUR = {
  id: 'unified-sidebar',
  preserveFocus: true,
  steps: [
    {
      id: 'unified-sidebar-view',
      title: 'Pick your sidebar view',
      body: '',
      // The slot outlives the list it holds, so switching views never moves the card.
      targetSelector: LIST,
      startTargetSelector: `[data-start-page], ${ACTIVE_ROW}`,
      requiredForStart: true,
      preferredPlacement: 'right',
      alignStart: true,
      control: { kind: 'sidebar-list-view' },
      primaryAction: { kind: 'complete', label: 'Done' }
    }
  ]
} as const satisfies ContextualTour
