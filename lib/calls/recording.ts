/**
 * Call recordings are never linked directly. The browser gets this app path;
 * the route checks the signed-in business owns the call and then redirects to
 * a short-lived signed URL from the voice provider.
 */
export function recordingPath(callId: string): string {
  return `/api/calls/${callId}/recording`;
}

/** Replace the stored provider recording URL with the authenticated app path. */
export function withPrivateRecording<T extends { id: string; recordingUrl?: string | null }>(call: T): T {
  return { ...call, recordingUrl: call.recordingUrl ? recordingPath(call.id) : null };
}
