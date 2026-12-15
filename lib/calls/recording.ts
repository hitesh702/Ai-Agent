import { withPrivateRecording } from "@/lib/calls/recording-path";
import { blockedRecordingCallIds } from "@/lib/privacy/recording-deletion";

export { recordingPath, withPrivateRecording } from "@/lib/calls/recording-path";

/** Hide recordings whose deletion has been durably requested, then rewrite the rest. */
export async function presentCalls<T extends { id: string; recordingUrl?: string | null }>(
  businessId: string,
  calls: T[],
): Promise<T[]> {
  const blocked = await blockedRecordingCallIds(businessId, calls.map((call) => call.id));
  return calls.map((call) => withPrivateRecording(blocked.has(call.id) ? { ...call, recordingUrl: null } : call));
}
