import { describe, expect, it } from 'vitest'
import {
  normalizeOpenInApplications,
  OPEN_IN_APP_ICON_MAX_DATA_URL_LENGTH,
  sanitizeOpenInAppIconDataUrl
} from './open-in-applications'

const VALID_1X1_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC'
const OVERSIZED_300X300_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAASwAAAEsCAIAAAD2HxkiAAABHUlEQVR4nO3BAQ0AAADCoPdPbQ43oAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIAnAyAYAAFGw74oAAAAAElFTkSuQmCC'

describe('normalizeOpenInApplications iconDataUrl invariant', () => {
  it('preserves valid compact PNG icons and strips unsafe or oversized iconDataUrl values without dropping rows', () => {
    const tooLongPng = `${VALID_1X1_PNG_DATA_URL}${'A'.repeat(OPEN_IN_APP_ICON_MAX_DATA_URL_LENGTH)}`
    const result = normalizeOpenInApplications([
      { id: 'valid', label: 'My App', command: 'my-app', iconDataUrl: VALID_1X1_PNG_DATA_URL },
      {
        id: 'svg',
        label: 'Svg App',
        command: 'svg-app',
        iconDataUrl: 'data:image/svg+xml,<svg/>'
      },
      {
        id: 'http',
        label: 'Net App',
        command: 'net-app',
        iconDataUrl: 'https://example.com/a.png'
      },
      { id: 'js', label: 'Js App', command: 'js-app', iconDataUrl: 'javascript:alert(1)' },
      { id: 'too-long', label: 'Long App', command: 'long-app', iconDataUrl: tooLongPng },
      {
        id: 'bad-b64',
        label: 'Bad App',
        command: 'bad-app',
        iconDataUrl: 'data:image/png;base64,not!'
      },
      {
        id: 'too-wide',
        label: 'Wide App',
        command: 'wide-app',
        iconDataUrl: OVERSIZED_300X300_PNG_DATA_URL
      },
      { id: 'plain', label: 'Plain App', command: 'plain-app' }
    ])

    expect(result).toEqual([
      { id: 'valid', label: 'My App', command: 'my-app', iconDataUrl: VALID_1X1_PNG_DATA_URL },
      { id: 'svg', label: 'Svg App', command: 'svg-app' },
      { id: 'http', label: 'Net App', command: 'net-app' },
      { id: 'js', label: 'Js App', command: 'js-app' },
      { id: 'too-long', label: 'Long App', command: 'long-app' },
      { id: 'bad-b64', label: 'Bad App', command: 'bad-app' },
      { id: 'too-wide', label: 'Wide App', command: 'wide-app' },
      { id: 'plain', label: 'Plain App', command: 'plain-app' }
    ])
    expect(sanitizeOpenInAppIconDataUrl(VALID_1X1_PNG_DATA_URL)).toBe(VALID_1X1_PNG_DATA_URL)
  })
})
