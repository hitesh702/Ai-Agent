export type StartOutboundCallInput = {
  callId: string;
  customerNumber: string;
  customerName: string;
  agent: {
    id: string;
    name: string;
    language: string;
    voice: string | null;
    systemPrompt: string | null;
    objective: string | null;
  };
  business: {
    id: string;
    name: string;
    description: string | null;
    phone: string | null;
    address: string | null;
    timezone?: string | null;
  };
  lead: {
    id: string;
    name: string;
    phone: string;
    notes: string | null;
  };
  knowledge: Array<{
    category: string;
    title: string;
    content: string;
  }>;
  serverUrl?: string;
  /** Spoken before the greeting. Recording disclosure is not included. */
  opening?: string | null;
  /** Ignored. Vapi cannot delay recording until after a disclosure, so the provider always sends recording off. */
  recordingEnabled?: boolean;
  /**
   * Server-side consent and suppression check. The provider must await this
   * immediately before the outbound HTTP request. A missing callback refuses
   * the request.
   */
  authorizeDispatch?: () => Promise<void>;
};

export type ProviderCallSnapshot = {
  providerCallId: string;
  status: string;
  transcript?: string;
  summary?: string;
  recordingUrl?: string;
  durationSeconds?: number;
  /** Provider clock, when the webhook included one. */
  startedAt?: Date;
  endedAt?: Date;
  /**
   * True when this duration is the one that should be billed.
   * False keeps a provisional duration that a later final event may replace.
   * Omitted means a terminal snapshot with a duration is final (direct sync).
   */
  billingFinal?: boolean;
  endedReason?: string;
  interest?: string;
  requirement?: string;
  followUpRequired?: boolean;
  /** "YYYY-MM-DD" in the business timezone */
  followUpDate?: string;
  /** "HH:mm" (24-hour) in the business timezone */
  followUpTime?: string;
  customerSentiment?: string;
  optOut?: boolean;
  raw: Record<string, unknown>;
};

export interface TelephonyProvider {
  readonly name: string;
  isConfigured(): boolean;
  /**
   * Reject unusable credentials before a call row is created.
   * Throws ProviderStartError when the provider cannot accept a call.
   */
  validateOutboundConfig?(): void;
  startOutboundCall(
    input: StartOutboundCallInput,
  ): Promise<{ providerCallId: string }>;
  fetchCall(providerCallId: string): Promise<ProviderCallSnapshot>;
  /** Short-lived download URL for the call recording, or null if there is none. */
  getRecordingDownloadUrl?(providerCallId: string): Promise<string | null>;
  /**
   * Ask the provider to delete one call's stored artifacts.
   * `accepted` means a single-call delete returned HTTP 2xx.
   * `asynchronous` means the provider only acknowledged a bulk job.
   * Neither field by itself means the recording bytes are gone.
   * `confirmed` remains for older callers and is not used as recording proof.
   */
  deleteCallArtifacts?(providerCallId: string): Promise<{
    confirmed: boolean;
    accepted?: boolean;
    asynchronous?: boolean;
  }>;
}
