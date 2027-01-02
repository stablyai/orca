import type { CustomPet, PetBobMode } from './pet-types'

export const PET_AGENT_BASE_ANIMATIONS = ['idle', 'running', 'waiting', 'review'] as const
export type PetAgentBaseAnimation = (typeof PET_AGENT_BASE_ANIMATIONS)[number]

/** Everything the pet's own window draws; an Orca window publishes it whenever it changes. */
export type PetWindowPresentation = {
  petId: string
  customPet: CustomPet | null
  size: number
  baseAnimation: PetAgentBaseAnimation
  bobMode?: PetBobMode
}

/** Asked from the pet's own window, applied by the Orca window that owns the pet preferences. */
export type PetWindowAction = 'move-inside' | 'hide'

/** Space kept above the sprite so its bob is never clipped by the window edge. */
export const PET_WINDOW_BOB_PX = 4

/** What the pet window's preload exposes to its page. */
export type PetWindowHost = {
  getPresentation: () => Promise<PetWindowPresentation | null>
  onPresentation: (listener: (presentation: PetWindowPresentation) => void) => () => void
  fit: (size: { width: number; height: number }) => Promise<void>
  drag: (grabbed: { x: number; y: number }) => Promise<void>
  endDrag: () => Promise<void>
  openMenu: () => Promise<void>
}
