import type {
  ArtifactCloudOperation,
  ArtifactListItem,
  ArtifactListPage,
  ArtifactPublishResult,
  ArtifactPublishedLink,
  ArtifactUpdateSource
} from '../../artifacts/artifacts'

export type ArtifactRpcResults = {
  'artifacts.delete': ArtifactCloudOperation<void>
  'artifacts.getPublishedLink': ArtifactCloudOperation<ArtifactPublishedLink | null>
  'artifacts.list': ArtifactCloudOperation<ArtifactListPage>
  'artifacts.publish': ArtifactCloudOperation<ArtifactPublishResult>
  'artifacts.resolveUpdateSource': ArtifactCloudOperation<ArtifactUpdateSource | null>
  'artifacts.updateSelected': ArtifactCloudOperation<ArtifactListItem>
}
