/**
 * Miotsu uses the Saelix Connect v1 manifest verbatim. These aliases keep the consumer vocabulary
 * in `src/shared/miotsu` without forking the validated S0B contract.
 */
export type {
  SaelixConnectApi as MiotsuManifestApi,
  SaelixConnectApplication as MiotsuManifestApplication,
  SaelixConnectAuthenticationHeader as MiotsuAuthenticationHeader,
  SaelixConnectAuthenticationMethod as MiotsuAuthenticationMethod,
  SaelixConnectCapability as MiotsuManifestCapability,
  SaelixConnectCompatibility as MiotsuManifestCompatibility,
  SaelixConnectIdentifiers as MiotsuManifestIdentifiers,
  SaelixConnectInstallation as MiotsuInstallation,
  SaelixConnectInterfaces as MiotsuManifestInterfaces,
  SaelixConnectLimits as MiotsuManifestLimits,
  SaelixConnectManifest as MiotsuManifest,
  SaelixConnectProfile as MiotsuManifestProfile,
  SaelixConnectWeb as MiotsuManifestWeb
} from '../saelix-connect/discovery-manifest'
