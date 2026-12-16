/**
 * Browser-safe recording path. This file must not import the database or the
 * deletion workflow. Client components use only this path.
 */
export function recordingPath(callId: string): string {
  return `/api/calls/${callId}/recording`;
}

/** Replace a stored provider recording URL with the authenticated app path. */
export function withPrivateRecording<T extends { id: string; recordingUrl?: string | null }>(call: T): T {
  return { ...call, recordingUrl: call.recordingUrl ? recordingPath(call.id) : null };
}
