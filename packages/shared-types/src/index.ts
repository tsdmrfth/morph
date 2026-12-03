export type SnapshotStatus = "valid" | "invalid";

export type BuildStatus = "queued" | "running" | "succeeded" | "failed";

export type PublicationState = "none" | "publishing" | "published" | "reconcile_required";

export interface PublishedUpdate {
  id: string;
  group: string;
  branch: string;
  message: string;
  runtimeVersion: string;
  platform: "ios" | "android";
}

export type JobType = "agent" | "build";

export type JobStatus = "queued" | "running" | "succeeded" | "failed";

export interface UserApp {
  userId: string;
  activeRuntimeVersion: string;
  updatedAt: string;
}

export interface AppSnapshot {
  id: string;
  userId: string;
  parentSnapshotId: string | null;
  baseShellCommit: string;
  runtimeVersion: string;
  sourceManifestHash: string;
  dependencyLockHash: string;
  status: SnapshotStatus;
  requestSummary: string | null;
  createdAt: string;
}

export interface Build {
  id: string;
  userId: string;
  snapshotId: string;
  shellCommit: string;
  runtimeVersion: string;
  dependencyLockHash: string;
  status: BuildStatus;
  operation: "publish" | "republish";
  sourceBuildId: string | null;
  channel: "production";
  platform: "ios" | "android";
  expectedGroupId: string | null;
  testRenderFailure: boolean;
  publicEnv: Record<string, string>;
  publicationState: PublicationState;
  publicationPlan: Record<string, unknown> | null;
  publicationResult: (PublishedUpdate & Record<string, unknown>) | null;
  errorCode: string | null;
  easUpdateGroupId: string | null;
  logsUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Job<Payload = unknown> {
  id: string;
  userId: string;
  type: JobType;
  status: JobStatus;
  payload: Payload;
  attempt: number;
  availableAt: string;
  lockedBy: string | null;
  lockedAt: string | null;
  createdAt: string;
  updatedAt: string;
}
