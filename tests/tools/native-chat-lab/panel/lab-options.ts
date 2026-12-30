import type { LabOptions } from '../launch/lab-config'

declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Window can only be extended by an interface.
  interface Window {
    /** Written into the page by the lab's Vite plugin. */
    __chatLab?: LabOptions
  }
}

const launched = window.__chatLab
if (!launched) {
  throw new Error('The lab panel only runs under `pnpm dev:chat-lab`.')
}

export const labOptions: LabOptions = launched
