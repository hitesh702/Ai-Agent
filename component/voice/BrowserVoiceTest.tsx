"use client";

import { useEffect, useRef, useState } from "react";
import {
  appendFinalTranscript,
  canEndVoiceTest,
  canStartVoiceTest,
  formatCallDuration,
  languageLabel,
  microphoneDeniedMessage,
  microphoneErrorMessage,
  voiceConnectionMessage,
  voiceTestStatusLabel,
  type TranscriptLine,
  type VoiceTestState,
} from "@/lib/voice-test/state";

type Props = {
  agentId: string;
  agentName: string;
  language: string;
};

type SavedSession = {
  id: string;
  status: string;
  transcript: TranscriptLine[];
  durationSeconds: number | null;
  errorMessage: string | null;
};

type VapiClient = {
  start: (assistant: Record<string, unknown>) => Promise<unknown>;
  stop: () => Promise<void> | void;
  on: (event: string, handler: (...args: unknown[]) => void) => void;
  removeAllListeners: () => void;
};

type SessionSnapshot = {
  id: string;
  run: number;
  messages: TranscriptLine[];
  startedAt: number | null;
  finished: boolean;
};

class PublicTestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PublicTestError";
  }
}

function emptySession(run: number): SessionSnapshot {
  return { id: "", run, messages: [], startedAt: null, finished: false };
}

function persistSession(input: {
  sessionId: string;
  status: "COMPLETED" | "FAILED";
  durationSeconds: number;
  transcript: TranscriptLine[];
  errorMessage?: string;
}) {
  void fetch("/api/voice-test/session/complete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    keepalive: true,
    body: JSON.stringify({
      sessionId: input.sessionId,
      status: input.status,
      durationSeconds: input.durationSeconds,
      transcript: input.transcript.slice(-80),
      ...(input.errorMessage ? { errorMessage: input.errorMessage.slice(0, 300) } : {}),
    }),
  }).catch(() => {
    // The live transcript remains on screen if saving fails.
  });
}

function sdkFailureMessage(event: unknown): string | null {
  const type =
    event && typeof event === "object" && "type" in event && typeof event.type === "string"
      ? event.type
      : "";
  if (type.startsWith("audio-processing")) return null;
  if (/NotAllowed|PermissionDenied|SecurityError/i.test(type)) return microphoneDeniedMessage();
  if (/NotFound|Overconstrained/i.test(type)) {
    return microphoneErrorMessage(new DOMException("missing", "NotFoundError"));
  }
  return voiceConnectionMessage(event);
}

function readError(payload: unknown, fallback: string) {
  if (payload && typeof payload === "object" && "error" in payload) {
    const error = (payload as { error?: unknown }).error;
    if (typeof error === "string" && error.trim()) return error;
  }
  return fallback;
}

export function BrowserVoiceTest({ agentId, agentName, language }: Props) {
  const vapiRef = useRef<VapiClient | null>(null);
  const stateRef = useRef<VoiceTestState>("IDLE");
  const lockRef = useRef(false);
  const runRef = useRef(0);
  const mountedRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  const timeoutRef = useRef<number | null>(null);
  const sessionRef = useRef<SessionSnapshot>(emptySession(0));

  const [status, setStatus] = useState<VoiceTestState>("IDLE");
  const [error, setError] = useState("");
  const [messages, setMessages] = useState<TranscriptLine[]>([]);
  const [partial, setPartial] = useState<TranscriptLine | null>(null);
  const [duration, setDuration] = useState(0);
  const [microphone, setMicrophone] = useState("Not requested");
  const [previous, setPrevious] = useState<SavedSession | null>(null);

  function setVoiceState(next: VoiceTestState) {
    stateRef.current = next;
    if (mountedRef.current) setStatus(next);
  }

  function clearConnectTimeout() {
    if (timeoutRef.current !== null) {
      window.clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  }

  async function stopClient(client: VapiClient | null) {
    if (!client) return;
    client.removeAllListeners();
    try {
      await client.stop();
    } catch {
      // The SDK throws if the call is already closed.
    }
  }

  async function finish(run: number, outcome: "COMPLETED" | "FAILED", errorMessage?: string) {
    const snapshot = sessionRef.current;
    if (snapshot.run !== run || snapshot.finished) return;
    snapshot.finished = true;
    clearConnectTimeout();
    abortRef.current?.abort();
    const client = vapiRef.current;
    if (client) vapiRef.current = null;
    await stopClient(client);

    if (snapshot.id) {
      const durationSeconds = snapshot.startedAt
        ? Math.min(600, Math.max(0, Math.round((Date.now() - snapshot.startedAt) / 1000)))
        : 0;
      persistSession({
        sessionId: snapshot.id,
        status: outcome,
        durationSeconds,
        transcript: snapshot.messages,
        errorMessage,
      });
      if (mountedRef.current && runRef.current === run) setDuration(durationSeconds);
    }

    if (runRef.current === run) lockRef.current = false;
    if (!mountedRef.current || runRef.current !== run) return;
    if (errorMessage) setError(errorMessage);
    if (!snapshot.id && outcome === "COMPLETED") setVoiceState("IDLE");
    else setVoiceState(outcome === "FAILED" ? "ERROR" : "COMPLETED");
  }

  function remember(run: number, line: TranscriptLine) {
    if (sessionRef.current.run !== run) return;
    const next = appendFinalTranscript(sessionRef.current.messages, line);
    sessionRef.current.messages = next;
    if (mountedRef.current && runRef.current === run) {
      setMessages(next);
      setPartial(null);
    }
  }

  async function startCall() {
    if (!canStartVoiceTest(stateRef.current, lockRef.current)) return;
    const run = runRef.current + 1;
    runRef.current = run;
    lockRef.current = true;
    sessionRef.current = emptySession(run);
    setError("");
    setPartial(null);
    setMessages([]);
    setDuration(0);

    if (!window.isSecureContext) {
      await finish(run, "FAILED", "Voice testing needs a secure page. Open this dashboard on https or localhost.");
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      await finish(run, "FAILED", "This browser cannot use a microphone. Use the latest Chrome or Safari.");
      return;
    }

    setVoiceState("REQUESTING_MICROPHONE");
    const abort = new AbortController();
    abortRef.current = abort;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
        signal: abort.signal,
      } as MediaStreamConstraints);
      stream.getTracks().forEach((track) => track.stop());
      if (mountedRef.current && runRef.current === run) setMicrophone("Allowed");
    } catch (err) {
      if (sessionRef.current.run !== run || sessionRef.current.finished) return;
      if (mountedRef.current) setMicrophone("Blocked");
      await finish(run, "FAILED", microphoneErrorMessage(err));
      return;
    }

    if (runRef.current !== run || sessionRef.current.finished) return;
    setVoiceState("CONNECTING");

    try {
      const response = await fetch("/api/voice-test/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ agentId }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        data?: {
          token?: string;
          assistant?: Record<string, unknown>;
          session?: { id?: string };
        };
      };
      if (!response.ok || !payload.ok) {
        throw new PublicTestError(readError(payload, "Unable to start the voice test"));
      }
      const token = payload.data?.token;
      const assistant = payload.data?.assistant;
      const sessionId = payload.data?.session?.id;
      if (!token || !assistant || !sessionId) {
        throw new PublicTestError("Invalid voice session response");
      }

      if (runRef.current !== run || sessionRef.current.finished) {
        persistSession({
          sessionId,
          status: "FAILED",
          durationSeconds: 0,
          transcript: [],
          errorMessage: "The test was ended before it connected.",
        });
        return;
      }
      sessionRef.current.id = sessionId;

      const { default: Vapi } = await import("@vapi-ai/web");
      if (runRef.current !== run || sessionRef.current.finished) {
        await finish(run, "FAILED", "The test was ended before it connected.");
        return;
      }

      const client = new Vapi(token, undefined, { avoidEval: true }) as unknown as VapiClient;
      vapiRef.current = client;
      const markLive = () => {
        if (runRef.current !== run || sessionRef.current.finished) return;
        clearConnectTimeout();
        if (!sessionRef.current.startedAt) sessionRef.current.startedAt = Date.now();
        if (stateRef.current === "CONNECTING" || stateRef.current === "REQUESTING_MICROPHONE") {
          setVoiceState("LISTENING");
        }
      };
      client.on("call-start-success", markLive);
      client.on("call-start", markLive);
      client.on("call-end", () => {
        if (runRef.current !== run || sessionRef.current.finished) return;
        setVoiceState("ENDING");
        void finish(run, "COMPLETED");
      });
      client.on("speech-start", () => {
        if (runRef.current !== run || sessionRef.current.finished) return;
        setVoiceState("SPEAKING");
      });
      client.on("speech-end", () => {
        if (runRef.current !== run || sessionRef.current.finished) return;
        if (stateRef.current === "SPEAKING") setVoiceState("LISTENING");
      });
      client.on("message", (message: unknown) => {
        if (runRef.current !== run || sessionRef.current.finished || !message || typeof message !== "object") return;
        const event = message as {
          type?: string;
          role?: string;
          transcript?: string;
          transcriptType?: string;
          status?: string;
        };
        if (event.type === "speech-update" && event.role === "assistant") {
          setVoiceState(event.status === "started" ? "SPEAKING" : "LISTENING");
          return;
        }
        if (event.type !== "transcript") return;
        if (event.role !== "user" && event.role !== "assistant") return;
        const text = event.transcript?.trim();
        if (!text) return;
        if (event.transcriptType === "partial") {
          if (mountedRef.current) setPartial({ role: event.role, text: text.slice(0, 500) });
          return;
        }
        if (event.transcriptType !== "final") return;
        remember(run, { role: event.role, text });
      });
      client.on("call-start-failed", (event: unknown) => {
        if (runRef.current !== run || sessionRef.current.finished) return;
        void finish(run, "FAILED", sdkFailureMessage(event) ?? voiceConnectionMessage(event));
      });
      client.on("error", (event: unknown) => {
        if (runRef.current !== run || sessionRef.current.finished) return;
        const message = sdkFailureMessage(event);
        if (!message) return;
        void finish(run, "FAILED", message);
      });

      timeoutRef.current = window.setTimeout(() => {
        if (runRef.current !== run || stateRef.current !== "CONNECTING") return;
        void finish(
          run,
          "FAILED",
          "The voice service did not connect. Try again. This does not place a phone call.",
        );
      }, 20000);

      const started = await client.start(assistant);
      if (!started && runRef.current === run && !sessionRef.current.finished) {
        await finish(run, "FAILED", "The voice service did not connect. Try again. This does not place a phone call.");
      }
    } catch (err) {
      if (sessionRef.current.run !== run || sessionRef.current.finished) return;
      const message = err instanceof PublicTestError ? err.message : voiceConnectionMessage(err);
      await finish(run, "FAILED", message);
    }
  }

  function endCall() {
    if (!canEndVoiceTest(stateRef.current)) return;
    const run = runRef.current;
    setVoiceState("ENDING");
    void finish(run, "COMPLETED");
  }

  useEffect(() => {
    mountedRef.current = true;
    const permissions = navigator.permissions;
    let permissionStatus: PermissionStatus | null = null;
    if (permissions?.query) {
      permissions
        .query({ name: "microphone" as PermissionName })
        .then((result) => {
          permissionStatus = result;
          const apply = () => {
            if (!mountedRef.current) return;
            setMicrophone(
              result.state === "granted" ? "Allowed" : result.state === "denied" ? "Blocked" : "Not requested",
            );
          };
          apply();
          result.onchange = apply;
        })
        .catch(() => {
          // Safari does not implement the microphone permission query.
        });
    }

    const controller = new AbortController();
    void fetch(`/api/voice-test/session?agentId=${encodeURIComponent(agentId)}`, {
      credentials: "same-origin",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) return null;
        return (await response.json()) as { data?: { session?: SavedSession | null } };
      })
      .then((payload) => {
        if (mountedRef.current && payload?.data?.session) setPrevious(payload.data.session);
      })
      .catch(() => {
        // A missing previous test does not block a new one.
      });

    return () => {
      mountedRef.current = false;
      controller.abort();
      if (permissionStatus) permissionStatus.onchange = null;
      clearConnectTimeout();
      abortRef.current?.abort();
      const client = vapiRef.current;
      vapiRef.current = null;
      const snapshot = sessionRef.current;
      if (client) {
        client.removeAllListeners();
        void client.stop();
      }
      if (snapshot.id && !snapshot.finished) {
        snapshot.finished = true;
        const durationSeconds = snapshot.startedAt
          ? Math.min(600, Math.round((Date.now() - snapshot.startedAt) / 1000))
          : 0;
        persistSession({
          sessionId: snapshot.id,
          status: "COMPLETED",
          durationSeconds,
          transcript: snapshot.messages,
        });
      }
      lockRef.current = false;
    };
  }, [agentId]);

  useEffect(() => {
    if (status !== "LISTENING" && status !== "SPEAKING") return;
    const timer = window.setInterval(() => {
      const startedAt = sessionRef.current.startedAt;
      if (startedAt && runRef.current === sessionRef.current.run) {
        setDuration(Math.max(0, Math.round((Date.now() - startedAt) / 1000)));
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [status]);

  const showingPrevious = messages.length === 0 && status === "IDLE" && (previous?.transcript.length ?? 0) > 0;
  const shownMessages = messages.length > 0 ? messages : showingPrevious ? previous?.transcript ?? [] : messages;
  const shownDuration =
    showingPrevious && previous?.durationSeconds != null ? previous.durationSeconds : duration;

  return (
    <section className="browser-voice-test">
      <div className="browser-voice-heading">
        <div>
          <h2>Browser Voice Test</h2>
          <p>Speak with this agent in your browser. This does not dial a phone number or start a phone call.</p>
        </div>
        <span className={`voice-status voice-status-${status}`} role="status">
          <i />
          {voiceTestStatusLabel(status)}
        </span>
      </div>

      <dl className="voice-meta">
        <div>
          <dt>AI agent</dt>
          <dd>{agentName}</dd>
        </div>
        <div>
          <dt>Language</dt>
          <dd>{languageLabel(language)}</dd>
        </div>
        <div>
          <dt>Microphone</dt>
          <dd>{microphone}</dd>
        </div>
        <div>
          <dt>Duration</dt>
          <dd>{formatCallDuration(shownDuration)}</dd>
        </div>
      </dl>

      <div className="browser-voice-actions">
        <button
          type="button"
          className="primary-btn"
          onClick={() => void startCall()}
          disabled={!canStartVoiceTest(status, false)}
        >
          {status === "REQUESTING_MICROPHONE" || status === "CONNECTING"
            ? "Starting..."
            : status === "COMPLETED"
              ? "Test again"
              : "Start Browser Test"}
        </button>
        <button type="button" className="voice-stop-btn" onClick={endCall} disabled={!canEndVoiceTest(status)}>
          End Browser Test
        </button>
      </div>

      <p className="voice-note">
        Vapi may charge for this voice session. The microphone is requested only after you press Start Browser Test.
        {status === "SPEAKING" ? " The agent is speaking." : ""}
        {status === "LISTENING" ? " The agent is listening." : ""}
      </p>

      {error ? (
        <p className="voice-error" role="alert">
          {error}
        </p>
      ) : null}

      <div className="voice-transcript" aria-live="polite">
        <h3>{showingPrevious ? "Last test transcript" : "Conversation transcript"}</h3>
        {shownMessages.length === 0 && !partial ? (
          <p className="voice-empty">Your conversation will appear here.</p>
        ) : (
          <div className="voice-message-list">
            {shownMessages.map((message, index) => (
              <div key={`${message.role}-${index}`} className={`voice-message voice-message-${message.role}`}>
                <strong>{message.role === "user" ? "You" : "AI agent"}</strong>
                <p>{message.text}</p>
              </div>
            ))}
            {partial ? (
              <div className={`voice-message voice-message-${partial.role} voice-message-partial`}>
                <strong>{partial.role === "user" ? "You" : "AI agent"}</strong>
                <p>{partial.text}</p>
              </div>
            ) : null}
          </div>
        )}
        {showingPrevious && previous?.errorMessage ? <p className="voice-error">{previous.errorMessage}</p> : null}
      </div>
    </section>
  );
}
