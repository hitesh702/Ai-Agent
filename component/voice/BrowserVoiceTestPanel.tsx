"use client";

import { useState } from "react";
import { BrowserVoiceTest } from "@/component/voice/BrowserVoiceTest";

export type BrowserTestAgentOption = {
  id: string;
  name: string;
  language: string;
};

export function BrowserVoiceTestPanel({ agents }: { agents: BrowserTestAgentOption[] }) {
  const [agentId, setAgentId] = useState(agents[0]?.id ?? "");
  const selected = agents.find((agent) => agent.id === agentId) ?? agents[0];

  if (!selected) {
    return <p className="voice-empty">Create an active AI agent before starting a browser voice test.</p>;
  }

  return (
    <div className="browser-voice-panel">
      <label className="browser-voice-agent">
        Agent
        <select
          value={selected.id}
          onChange={(event) => setAgentId(event.target.value)}
          disabled={agents.length < 2}
        >
          {agents.map((agent) => (
            <option key={agent.id} value={agent.id}>
              {agent.name} ({agent.language})
            </option>
          ))}
        </select>
      </label>
      <BrowserVoiceTest
        key={selected.id}
        agentId={selected.id}
        agentName={selected.name}
        language={selected.language}
      />
    </div>
  );
}
