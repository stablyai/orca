import type { ContextualTour } from './contextual-tours'

/** Started only from the App rail intro's Preview, while the rail is previewing. */
export const APP_RAIL_TOUR = {
  id: 'app-rail',
  steps: [
    {
      id: 'app-rail-activity',
      title: 'Know when agents need you',
      body: 'Questions, finished runs and bot requests land in one inbox. A blue dot means something’s waiting.',
      targetSelector: '[data-app-rail-item="activity"]',
      requiredForStart: true,
      preferredPlacement: 'right'
    },
    {
      id: 'app-rail-pages',
      title: 'Every page, one click away',
      body: 'Tasks, Automations, Skills and more live on the rail now. Use ••• to choose which ones show.',
      targetSelector: '[data-app-rail-item="customize"], [data-app-rail-item="more"]',
      preferredPlacement: 'right'
    },
    {
      id: 'app-rail-hide',
      title: 'Need the room? Tuck it away',
      body: 'Use the tab on the rail’s edge to toggle auto-hide. After the tour, point at the left edge of the window to reveal a hidden rail.',
      targetSelector: '[data-contextual-tour-target="app-rail-hide-handle"]',
      preferredPlacement: 'right',
      primaryAction: { kind: 'complete', label: 'Done' }
    }
  ]
} as const satisfies ContextualTour
