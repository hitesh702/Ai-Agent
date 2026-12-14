export const VOICE_TEST_STATES = [
  "IDLE",
  "REQUESTING_MICROPHONE",
  "CONNECTING",
  "LISTENING",
  "SPEAKING",
  "ENDING",
  "COMPLETED",
  "ERROR",
] as const;

export type VoiceTestState = (typeof VOICE_TEST_STATES)[number];

const STARTABLE = new Set<VoiceTestState>(["IDLE", "COMPLETED", "ERROR"]);
const LIVE = new Set<VoiceTestState>([
  "REQUESTING_MICROPHONE",
  "CONNECTING",
  "LISTENING",
  "SPEAKING",
]);

/** One browser session at a time. A second click while locked or live does nothing. */
export function canStartVoiceTest(state: VoiceTestState, locked: boolean): boolean {
  return !locked && STARTABLE.has(state);
}

export function canEndVoiceTest(state: VoiceTestState): boolean {
  return LIVE.has(state);
}

export function voiceTestStatusLabel(state: VoiceTestState): string {
  switch (state) {
    case "IDLE":
      return "Not started";
    case "REQUESTING_MICROPHONE":
      return "Requesting microphone";
    case "CONNECTING":
      return "Connecting";
    case "LISTENING":
      return "Listening";
    case "SPEAKING":
      return "AI speaking";
    case "ENDING":
      return "Ending";
    case "COMPLETED":
      return "Test completed";
    case "ERROR":
      return "Error";
  }
}

export function languageLabel(language: string): string {
  if (language === "HINDI") return "Hindi";
  if (language === "ENGLISH") return "English";
  return "Hinglish";
}

export function formatCallDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.min(600, Math.floor(totalSeconds)));
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes}:${rest.toString().padStart(2, "0")}`;
}

export function microphoneDeniedMessage(): string {
  return "Microphone access was blocked. In Chrome, click the lock icon in the address bar, set Microphone to Allow, and try again. In Safari, open Safari Settings, then Websites, then Microphone, allow this site, and reload the page.";
}

export function microphoneErrorMessage(error: unknown): string {
  const name = error instanceof DOMException ? error.name : error instanceof Error ? error.name : "";
  if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError") {
    return microphoneDeniedMessage();
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return "No microphone was found. Connect a microphone, then start the test again.";
  }
  if (name === "AbortError") {
    return "Microphone access was cancelled.";
  }
  return "The browser could not open the microphone. Use the latest Chrome or Safari on a secure page (https or localhost), then try again.";
}

/** Provider errors can echo credentials. Only a short, generic message reaches the UI. */
export function voiceConnectionMessage(error: unknown): string {
  const raw = extractMessage(error);
  if (/notallowed|permission denied|microphone/i.test(raw)) return microphoneDeniedMessage();
  if (/\b(401|403)\b|unauthorized|jwt|invalid key|origin/i.test(raw)) {
    return "The voice session was rejected. End the test and start again from this dashboard. If it continues, check the server Vapi organization settings.";
  }
  return "Voice connection failed. Check your network and try again. This test does not place a phone call.";
}

function extractMessage(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, 180);
  if (typeof error === "string") return error.slice(0, 180);
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") return message.slice(0, 180);
  }
  return "";
}

export type TranscriptLine = {
  role: "user" | "assistant";
  text: string;
};

export function appendFinalTranscript(
  lines: TranscriptLine[],
  line: TranscriptLine,
): TranscriptLine[] {
  const text = line.text.trim().slice(0, 500);
  if (!text) return lines;
  const previous = lines[lines.length - 1];
  if (previous && previous.role === line.role && previous.text === text) return lines;
  return [...lines, { role: line.role, text }];
}
