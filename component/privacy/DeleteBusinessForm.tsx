"use client";

import { useActionState } from "react";
import { deleteBusinessAction, type DeletionActionState } from "@/lib/privacy/actions";

const initial: DeletionActionState = {};

export function DeleteBusinessForm({ businessName }: { businessName: string }) {
  const [state, action, pending] = useActionState(deleteBusinessAction, initial);
  return (
    <form action={action} className="auth-form">
      <p>
        Deleting {businessName} removes the workspace, its leads, and its call
        history. Recordings are submitted for provider deletion. Do-not-call
        suppressions and privacy audit records are kept so a later call is not
        placed to someone who opted out. If this is your only workspace, the
        account is deleted too. This does not promise a refund.
      </p>
      {state.error ? <p className="form-error">{state.error}</p> : null}
      <label>
        Type the business name
        <input name="confirmName" type="text" required autoComplete="off" />
      </label>
      <label>
        Current password
        <input name="password" type="password" required autoComplete="current-password" />
      </label>
      <label>
        <input name="confirm" type="checkbox" value="on" /> I understand this
        permanently deletes this workspace.
      </label>
      <button type="submit" className="primary-btn" disabled={pending}>
        {pending ? "Deleting…" : "Delete workspace"}
      </button>
    </form>
  );
}
