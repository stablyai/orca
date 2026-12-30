import { BROWSER_EXTENSION_DISCOVERY_TOUR } from './browser-extension-discovery-tour'
import { APP_RAIL_TOUR } from './app-rail-tour'
import { UNIFIED_SIDEBAR_TOUR } from './unified-sidebar-tour'
import type { FeatureInteractionId } from '../interactions/feature-interaction-catalog'

export type ContextualTourId =
  | 'workspace-board'
  | 'workspace-agent-sessions'
  | 'browser'
  | 'browser-extensions'
  | 'client-hosted-browser'
  | 'tasks'
  | 'automations'
  | 'floating-workspace'
  | 'workspace-creation'
  | 'projects-collapse-all'
  | 'app-rail'
  | 'unified-sidebar'

export type ContextualTourStepControl =
  | { kind: 'auto-rename-branch-from-work' }
  | { kind: 'browser-extension-icons'; colored: boolean }
  | { kind: 'sidebar-list-view' }

export type ContextualTourStepActionKind =
  | 'next'
  | 'complete'
  | 'split-terminal-pane'
  | 'split-chat-pane'
  | 'create-worktree'
  | 'show-worktrees'
  | 'open-tasks'
  | 'open-getting-started'
  | 'open-client-hosted-browser-settings'
  | 'open-chrome-web-store'

export type ContextualTourStepAction = {
  kind: ContextualTourStepActionKind
  label: string
}

export type ContextualTourStepPlacement = 'top' | 'right' | 'bottom' | 'left'

export type ContextualTourStep = {
  // Stable anchor for localized copy — position-keyed translations shift onto the wrong step when one is inserted.
  id: string
  title: string
  body: string
  /** Comma-separated alternatives, most wanted first. */
  targetSelector: string
  /** Require a specific target to start, even when later navigation has a fallback. */
  startTargetSelector?: string
  requiredForStart?: boolean
  fallbackCopy?: string
  preferredPlacement?: ContextualTourStepPlacement
  /** Lines the card up with the target's start edge, so a tall one stays beside it. */
  alignStart?: boolean
  targetPulse?: boolean
  control?: ContextualTourStepControl
  primaryAction?: ContextualTourStepAction
  secondaryAction?: ContextualTourStepAction
  advanceOnFeatureInteraction?: FeatureInteractionId
  /** Labels a step that announces a newly shipped feature. */
  badge?: 'new'
}

export type ContextualTour = {
  id: ContextualTourId
  kind?: 'announcement'
  preserveFocus?: boolean
  allowedActiveModals?: readonly string[]
  steps: readonly ContextualTourStep[]
}

export const CONTEXTUAL_TOURS = [
  {
    id: 'workspace-board',
    steps: [
      {
        id: 'workspace-board-plan',
        title: 'Plan work on the board',
        body: 'Use the board when you want to see workspaces by status instead of by project.',
        targetSelector: '[data-contextual-tour-target="workspace-board-center"]',
        requiredForStart: true,
        preferredPlacement: 'bottom'
      },
      {
        id: 'workspace-board-lanes',
        title: 'Move work through lanes',
        body: 'Drag workspaces between lanes as their status changes.',
        targetSelector:
          '[data-contextual-tour-target="workspace-board-done-lane"], [data-contextual-tour-target="workspace-board-lanes"]'
      }
    ]
  },
  {
    id: 'workspace-agent-sessions',
    steps: [
      {
        id: 'agent-sessions-new-tab',
        title: 'New agents start here',
        body: 'Click + to start an agent, a terminal, or a browser tab.',
        // The Unified sidebar's own tour teaches where agents and tasks start, so there only the split shows.
        targetSelector:
          '[data-sidebar-layout="classic"] [data-contextual-tour-target="tab-create-menu"]',
        requiredForStart: true,
        preferredPlacement: 'bottom',
        targetPulse: true
      },
      // Exactly one split step shows: its target exists only for the active tab's kind.
      {
        id: 'agent-sessions-split-chat',
        title: 'Open a pane beside the chat',
        body: 'Press {terminal.splitRight}, or click the split button at the top of the chat. Each side gets its own tabs.',
        targetSelector:
          '[data-contextual-tour-target="chat-pane-split-target"], [data-contextual-tour-target="workspace-agent-terminal-tip"][data-active-content-type="agent-session"]',
        requiredForStart: true,
        preferredPlacement: 'bottom',
        primaryAction: { kind: 'split-chat-pane', label: 'Split pane' },
        advanceOnFeatureInteraction: 'tab-splits'
      },
      {
        id: 'agent-sessions-split',
        title: 'Split a terminal pane',
        body: 'Open a second terminal pane with {terminal.splitRight}, or right-click the pane for split options.',
        targetSelector:
          '[data-contextual-tour-target="terminal-pane-split-target"], [data-contextual-tour-target="workspace-agent-terminal-tip"][data-active-content-type="terminal"]',
        requiredForStart: true,
        preferredPlacement: 'bottom',
        primaryAction: { kind: 'split-terminal-pane', label: 'Split terminal' },
        advanceOnFeatureInteraction: 'terminal-pane-split'
      },
      {
        id: 'agent-sessions-parallel',
        title: 'Start another task in parallel',
        body: 'Each worktree gets its own branch, so parallel work stays separate.',
        targetSelector:
          '[data-sidebar-layout="classic"] [data-contextual-tour-target="workspace-create-control"]',
        preferredPlacement: 'right',
        targetPulse: true
      }
    ]
  },
  {
    id: 'browser',
    steps: [
      {
        id: 'browser-annotate',
        title: 'Mark design feedback in place',
        body: 'Annotate elements and send those notes to an agent.',
        targetSelector: '[data-contextual-tour-target="browser-annotation-control"]',
        requiredForStart: true,
        preferredPlacement: 'bottom'
      },
      {
        id: 'browser-logins',
        title: 'Stay logged in',
        body: 'Bring your existing logins into Orca to stay signed in immediately.',
        // Prefer visible Import; use overflow after the hint is dismissed.
        targetSelector:
          '[data-contextual-tour-target="browser-import-hint"], [data-contextual-tour-target="browser-import-cookies-control"]',
        preferredPlacement: 'bottom'
      }
    ]
  },
  BROWSER_EXTENSION_DISCOVERY_TOUR,
  {
    id: 'client-hosted-browser',
    steps: [
      {
        id: 'client-hosted-browser-intro',
        title: 'This page renders on your desktop',
        body: 'Remote browser tabs now render on this device. Network traffic still goes through the remote host.',
        targetSelector: '[data-contextual-tour-target="client-hosted-browser-controls"]',
        requiredForStart: true,
        preferredPlacement: 'bottom',
        primaryAction: { kind: 'complete', label: 'Got it' },
        secondaryAction: { kind: 'open-client-hosted-browser-settings', label: 'Browser settings' }
      }
    ]
  },
  {
    id: 'tasks',
    steps: [
      {
        id: 'tasks-source',
        title: 'Choose the work source',
        body: 'Switch between connected providers and project filters without changing pages.',
        targetSelector: '[data-contextual-tour-target="tasks-source-filters"]',
        requiredForStart: true
      },
      {
        id: 'tasks-filter',
        title: 'Filter to the work you need',
        body: 'Use presets and search to narrow issues, reviews, merge requests, or tasks.',
        targetSelector: '[data-contextual-tour-target="tasks-search-presets"]'
      },
      {
        id: 'tasks-start',
        title: 'Start from work items',
        body: 'Use Start or Open on a task, issue, review, or merge request to bring its context into a workspace.',
        targetSelector:
          '[data-contextual-tour-target="tasks-start-workspace"], [data-contextual-tour-target="tasks-actions"], [data-contextual-tour-target="tasks-search-presets"]'
      }
    ]
  },
  {
    id: 'automations',
    steps: [
      {
        id: 'automations-intro',
        title: 'What is an automation?',
        body: 'Automations run agent work on a schedule. Add an automation by clicking this button.',
        targetSelector: '[data-contextual-tour-target="automations-create"]',
        requiredForStart: true
      },
      {
        id: 'automations-results',
        title: 'Find the results',
        body: 'Runs show when automations ran, what happened, and where to inspect their output.',
        targetSelector: '[data-contextual-tour-target="automations-runs"]'
      }
    ]
  },
  {
    id: 'floating-workspace',
    steps: [
      {
        id: 'floating-workspace-repos',
        title: 'Run an agent across every repo',
        body: 'Agents here run in any folder you choose. Point one at the directory above your services to work across all your repos at once.',
        // Action anchors exist only in empty state; use the panel when floating tabs already exist.
        targetSelector:
          '[data-contextual-tour-target="floating-workspace-new-terminal"], [data-contextual-tour-target="floating-workspace-surface"]',
        requiredForStart: true,
        preferredPlacement: 'left'
      },
      {
        id: 'floating-workspace-scratchpad',
        title: 'Or use it as a scratchpad',
        body: 'Open agents, terminals, notes, and browser tabs without cluttering your current workspace.',
        targetSelector:
          '[data-contextual-tour-target="floating-workspace-new-markdown"], [data-contextual-tour-target="floating-workspace-surface"]',
        preferredPlacement: 'left'
      }
    ]
  },
  {
    id: 'projects-collapse-all',
    preserveFocus: true,
    steps: [
      {
        id: 'projects-collapse-all-intro',
        badge: 'new',
        title: 'Collapse all projects at once',
        body: 'Press {sidebar.projects.toggleCollapse}, click this button, or Alt-click any project header.',
        targetSelector:
          '[data-contextual-tour-target="projects-collapse-all"]:has([data-projects-collapse-toggle])',
        requiredForStart: true,
        preferredPlacement: 'bottom',
        primaryAction: { kind: 'complete', label: 'Got it' }
      }
    ]
  },
  {
    id: 'workspace-creation',
    allowedActiveModals: ['new-workspace-composer'],
    steps: [
      {
        id: 'workspace-creation-project',
        title: 'Pick a project',
        body: 'Each task gets its own worktree and branch.',
        targetSelector: '[data-contextual-tour-target="workspace-creation-project"]',
        requiredForStart: true
      },
      {
        id: 'workspace-creation-name',
        title: 'Name your workspace',
        body: 'Link an issue or PR, or leave blank to auto-name.',
        targetSelector: '[data-contextual-tour-target="workspace-creation-name"]',
        control: { kind: 'auto-rename-branch-from-work' }
      },
      {
        id: 'workspace-creation-agent',
        title: 'Choose an agent',
        body: 'Opens when this worktree is created.',
        targetSelector: '[data-contextual-tour-target="workspace-creation-agent"]'
      }
    ]
  },
  APP_RAIL_TOUR,
  UNIFIED_SIDEBAR_TOUR
] as const satisfies readonly ContextualTour[]

export type ContextualTourStepId = (typeof CONTEXTUAL_TOURS)[number]['steps'][number]['id']

export const CONTEXTUAL_TOUR_IDS = CONTEXTUAL_TOURS.map((tour) => tour.id)

export function isContextualTourId(value: unknown): value is ContextualTourId {
  return typeof value === 'string' && CONTEXTUAL_TOUR_IDS.includes(value as ContextualTourId)
}

export function getContextualTour(id: ContextualTourId): ContextualTour {
  return CONTEXTUAL_TOURS.find((tour) => tour.id === id)!
}

export const getContextualTourStepIndex = (id: ContextualTourId, stepId: ContextualTourStepId) =>
  getContextualTour(id).steps.findIndex((step) => step.id === stepId)

export function normalizeContextualTourIds(value: unknown): ContextualTourId[] {
  if (!Array.isArray(value)) {
    return []
  }

  const seen = new Set<ContextualTourId>()
  for (const item of value) {
    if (isContextualTourId(item)) {
      seen.add(item)
    }
  }
  return [...seen]
}
