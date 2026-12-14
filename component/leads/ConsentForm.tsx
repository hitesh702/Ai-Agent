"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { recordLeadConsent } from "./api";
import type { LeadRecord } from "./types";

type ConsentChoice = "GRANTED" | "DENIED" | "WITHDRAWN";

export type ConsentLead = Pick<
  LeadRecord,
  "id" | "consentStatus" | "consentAt" | "consentVersion" | "consentSource" | "doNotCall"
>;

function isChoice(value: string): value is ConsentChoice {
  return value === "GRANTED" || value === "DENIED" || value === "WITHDRAWN";
}

export function ConsentForm({
  lead,
  onSaved,
}: {
  lead: ConsentLead;
  onSaved?: (lead: LeadRecord) => void;
}) {
  const router = useRouter();
  const [choice, setChoice] = useState("");
  const [source, setSource] = useState("");
  const [version, setVersion] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const selected = isChoice(choice) ? choice : "";

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) {
      setError("Choose GRANTED, DENIED, or WITHDRAWN. Consent is never granted automatically.");
      return;
    }
    if (selected === "GRANTED" && lead.doNotCall) {
      setError("This lead is opted out. Recording consent does not allow calls.");
      return;
    }
    if (!source.trim()) {
      setError("Enter the source of this consent.");
      return;
    }
    if (selected === "GRANTED" && !version.trim()) {
      setError("Enter the consent text version.");
      return;
    }
    setPending(true);
    setError(null);
    try {
      const updated = await recordLeadConsent(lead.id, {
        consentStatus: selected,
        consentSource: source.trim(),
        ...(version.trim() ? { consentVersion: version.trim() } : {}),
      });
      onSaved?.(updated);
      setChoice("");
      setSource("");
      setVersion("");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save consent");
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="lm-section">
      <h3>Calling consent</h3>
      <dl className="lm-meta">
        <div>
          <dt>Status</dt>
          <dd>{lead.consentStatus}</dd>
        </div>
        <div>
          <dt>Recorded</dt>
          <dd>{lead.consentAt ? new Date(lead.consentAt).toLocaleString() : "Not recorded"}</dd>
        </div>
        <div>
          <dt>Source</dt>
          <dd>{lead.consentSource || "—"}</dd>
        </div>
        <div>
          <dt>Version</dt>
          <dd>{lead.consentVersion || "—"}</dd>
        </div>
        <div>
          <dt>Do not call</dt>
          <dd>{lead.doNotCall ? "Yes — calls stay blocked" : "No"}</dd>
        </div>
      </dl>
      <form className="lm-consent-form" onSubmit={submit}>
        <label>
          Decision
          <select
            value={choice}
            onChange={(event) => setChoice(event.target.value)}
            required
            aria-label="Consent decision"
          >
            <option value="">Select a decision</option>
            <option value="GRANTED" disabled={lead.doNotCall}>
              GRANTED
            </option>
            <option value="DENIED">DENIED</option>
            <option value="WITHDRAWN">WITHDRAWN</option>
          </select>
        </label>
        <label>
          Source
          <input
            value={source}
            onChange={(event) => setSource(event.target.value)}
            maxLength={80}
            required
            placeholder="Signed form or website checkbox"
          />
        </label>
        <label>
          Consent text version
          <input
            value={version}
            onChange={(event) => setVersion(event.target.value)}
            maxLength={40}
            required={selected === "GRANTED"}
            placeholder="notice-2026-01"
          />
        </label>
        {error ? <p role="alert">{error}</p> : null}
        <button type="submit" className="lm-btn lm-btn--primary" disabled={pending}>
          {pending ? "Saving" : "Record consent"}
        </button>
      </form>
    </section>
  );
}
