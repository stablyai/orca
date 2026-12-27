// @protected-copy scope=file
import { GOOGLE_CREDENTIALS_PAGE } from './google-client-config'
import { HOST_COPY } from '../host-copy/host-copy'

/** Desktop and mobile each pass their own translator, so the copy resolves in that surface's catalog. */
type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string

/** Where to get a Desktop app client file; the link is always Orca's own constant, never the host's. */
function desktopClientSteps(t: Translate): string {
  return t('hostCopy.desktopClientSteps', HOST_COPY.desktopClientSteps, {
    page: GOOGLE_CREDENTIALS_PAGE
  })
}

/** A Google code from the host (sign-in, client file, readiness) in the reader's language; null for
 *  any other code. */
export function googleHostCopyText(code: string, t: Translate): string | null {
  switch (code) {
    case 'googleSignInNetwork':
      return t('hostCopy.googleSignInNetwork', HOST_COPY.googleSignInNetwork)
    case 'googleSignInInvalidClient':
      return t('hostCopy.googleSignInInvalidClient', HOST_COPY.googleSignInInvalidClient)
    case 'googleSignInInvalidGrant':
      return t('hostCopy.googleSignInInvalidGrant', HOST_COPY.googleSignInInvalidGrant)
    case 'googleSignInRefused':
      return t('hostCopy.googleSignInRefused', HOST_COPY.googleSignInRefused)
    case 'googleSignInNoAccount':
      return t('hostCopy.googleSignInNoAccount', HOST_COPY.googleSignInNoAccount)
    case 'googleSignInNoRefreshToken':
      return t('hostCopy.googleSignInNoRefreshToken', HOST_COPY.googleSignInNoRefreshToken)
    case 'googleSignInSaveFailed':
      return t('hostCopy.googleSignInSaveFailed', HOST_COPY.googleSignInSaveFailed)
    case 'googleSignInExpired':
      return t('hostCopy.googleSignInExpired', HOST_COPY.googleSignInExpired)
    case 'googleSignInCancelled':
      return t('hostCopy.googleSignInCancelled', HOST_COPY.googleSignInCancelled)
    case 'googleSignInPortUnavailable':
      return t('hostCopy.googleSignInPortUnavailable', HOST_COPY.googleSignInPortUnavailable)
    case 'googleSignInFailed':
      return t('hostCopy.googleSignInFailed', HOST_COPY.googleSignInFailed)
    case 'googleSignInNotStarted':
      return t('hostCopy.googleSignInNotStarted', HOST_COPY.googleSignInNotStarted)
    case 'googleReadOnlyGrantUnconfirmed':
      return t('hostCopy.googleReadOnlyGrantUnconfirmed', HOST_COPY.googleReadOnlyGrantUnconfirmed)
    case 'googleReadOnlyGrantTooBroad':
      return t('hostCopy.googleReadOnlyGrantTooBroad', HOST_COPY.googleReadOnlyGrantTooBroad)
    case 'googleExistingGrantAtRisk':
      return t('hostCopy.googleExistingGrantAtRisk', HOST_COPY.googleExistingGrantAtRisk)
    case 'googleReadOnlyPhoneUpdateRequired':
      return t(
        'hostCopy.googleReadOnlyPhoneUpdateRequired',
        HOST_COPY.googleReadOnlyPhoneUpdateRequired
      )
    case 'desktopClientSteps':
      return desktopClientSteps(t)
    case 'googleClientFileTooLarge':
      return t('hostCopy.googleClientFileTooLarge', HOST_COPY.googleClientFileTooLarge, {
        steps: desktopClientSteps(t)
      })
    case 'googleClientFileNotJson':
      return t('hostCopy.googleClientFileNotJson', HOST_COPY.googleClientFileNotJson, {
        steps: desktopClientSteps(t)
      })
    case 'googleClientFileNotClient':
      return t('hostCopy.googleClientFileNotClient', HOST_COPY.googleClientFileNotClient, {
        steps: desktopClientSteps(t)
      })
    case 'googleClientFileServiceAccount':
      return t(
        'hostCopy.googleClientFileServiceAccount',
        HOST_COPY.googleClientFileServiceAccount,
        { steps: desktopClientSteps(t) }
      )
    case 'googleClientFileSavedSignIn':
      return t('hostCopy.googleClientFileSavedSignIn', HOST_COPY.googleClientFileSavedSignIn, {
        steps: desktopClientSteps(t)
      })
    case 'googleClientFileWebClient':
      return t('hostCopy.googleClientFileWebClient', HOST_COPY.googleClientFileWebClient, {
        steps: desktopClientSteps(t)
      })
    case 'googleClientFileNotOAuth':
      return t('hostCopy.googleClientFileNotOAuth', HOST_COPY.googleClientFileNotOAuth, {
        steps: desktopClientSteps(t)
      })
    case 'googleClientFileNoSecret':
      return t('hostCopy.googleClientFileNoSecret', HOST_COPY.googleClientFileNoSecret, {
        steps: desktopClientSteps(t)
      })
    case 'googleClientFileDamaged':
      return t('hostCopy.googleClientFileDamaged', HOST_COPY.googleClientFileDamaged, {
        steps: desktopClientSteps(t)
      })
    case 'googleReadinessUnreachable':
      return t('hostCopy.googleReadinessUnreachable', HOST_COPY.googleReadinessUnreachable)
    default:
      return null
  }
}
