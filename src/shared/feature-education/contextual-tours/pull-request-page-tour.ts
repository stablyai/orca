import type { ContextualTour } from './contextual-tours'

export const PULL_REQUEST_PAGE_TOUR = {
  id: 'pull-request-page',
  preserveFocus: true,
  steps: [
    {
      id: 'pull-request-page-intro',
      title: 'Checks is now the PR view',
      body: '',
      targetSelector: 'button[data-activity-item-id="checks"]',
      requiredForStart: true,
      preferredPlacement: 'bottom',
      primaryAction: { kind: 'complete', label: 'Got it' }
    }
  ]
} as const satisfies ContextualTour
