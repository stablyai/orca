import {
  hasFeatureInteraction,
  type FeatureInteractionState
} from '../interactions/feature-interactions'
import type { ContextualTour, ContextualTourStep } from './contextual-tours'

// A step that waits for a user action is done only once that action succeeded, never when it is shown.
export function isContextualTourStepDone(
  step: ContextualTourStep,
  featureInteractions: FeatureInteractionState
): boolean {
  return (
    step.advanceOnFeatureInteraction !== undefined &&
    hasFeatureInteraction(featureInteractions, step.advanceOnFeatureInteraction)
  )
}

export function hasContextualTourActionStep(tour: ContextualTour): boolean {
  return (
    tour.kind !== 'announcement' &&
    tour.steps.some((step) => step.advanceOnFeatureInteraction !== undefined)
  )
}

/** Such a tour never pulls the keyboard from the page; it owns it only while focus is inside its tip. */
export function contextualTourLeavesFocusInPage(tour: ContextualTour): boolean {
  return tour.preserveFocus === true || hasContextualTourActionStep(tour)
}

export function hasUndoneContextualTourAction(
  tour: ContextualTour,
  featureInteractions: FeatureInteractionState,
  fromStepIndex = 0
): boolean {
  return (
    hasContextualTourActionStep(tour) &&
    tour.steps
      .slice(fromStepIndex)
      .some(
        (step) =>
          step.advanceOnFeatureInteraction !== undefined &&
          !isContextualTourStepDone(step, featureInteractions)
      )
  )
}
