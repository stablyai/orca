import type {
  ArtifactCloudOperation,
  ArtifactListPage,
  ArtifactLocalSources,
  ArtifactPublishResult,
  ArtifactPublishedLink
} from '../../artifacts/artifacts'

export type ArtifactRpcResults = {
  'artifacts.delete': ArtifactCloudOperation<void>
  'artifacts.getPublishedLink': ArtifactCloudOperation<ArtifactPublishedLink | null>
  'artifacts.list': ArtifactCloudOperation<ArtifactListPage>
  'artifacts.listLocalSources': ArtifactCloudOperation<ArtifactLocalSources>
  'artifacts.publish': ArtifactCloudOperation<ArtifactPublishResult>
}
