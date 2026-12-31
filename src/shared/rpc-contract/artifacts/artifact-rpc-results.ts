import type {
  ArtifactCloudOperation,
  ArtifactListItem,
  ArtifactListPage,
  ArtifactPublishResult,
  ArtifactPublishedLink
} from '../../artifacts/artifacts'

export type ArtifactRpcResults = {
  'artifacts.delete': ArtifactCloudOperation<void>
  'artifacts.getPublishedLink': ArtifactCloudOperation<ArtifactPublishedLink | null>
  'artifacts.list': ArtifactCloudOperation<ArtifactListPage>
  'artifacts.publish': ArtifactCloudOperation<ArtifactPublishResult>
  'artifacts.share': ArtifactCloudOperation<ArtifactListItem>
  'artifacts.unshare': ArtifactCloudOperation<void>
  'artifacts.update': ArtifactCloudOperation<ArtifactListItem>
}
