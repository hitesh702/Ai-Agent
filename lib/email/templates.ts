function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function page(title: string, body: string): { subject: string; html: string; text: string } {
  return {
    subject: title,
    html: `<p>${body}</p>`,
    text: body.replaceAll(/<[^>]+>/g, ""),
  };
}

export function welcomeEmail(name: string) {
  const safe = escapeHtml(name.trim() || "there");
  return page(
    "Welcome to Smartcall",
    `Hello ${safe}. Your Smartcall workspace is ready. You can sign in and finish your business profile.`,
  );
}

export function verificationEmail(name: string, link: string) {
  const safe = escapeHtml(name.trim() || "there");
  const href = escapeHtml(link);
  return {
    subject: "Verify your Smartcall email",
    html: `<p>Hello ${safe}. Confirm this address by opening <a href="${href}">${href}</a>. The link expires in 24 hours. Signing in still works before you confirm.</p>`,
    text: `Hello ${name.trim() || "there"}. Confirm your email: ${link}. The link expires in 24 hours.`,
  };
}

export function passwordResetEmail(name: string, link: string) {
  const safe = escapeHtml(name.trim() || "there");
  const href = escapeHtml(link);
  return {
    subject: "Reset your Smartcall password",
    html: `<p>Hello ${safe}. Reset your password: <a href="${href}">${href}</a>. The link expires in 30 minutes. If you did not ask for this, you can ignore this email.</p>`,
    text: `Hello ${name.trim() || "there"}. Reset your password: ${link}. The link expires in 30 minutes. If you did not ask for this, you can ignore this email.`,
  };
}

export function paymentConfirmationEmail(name: string, plan: string) {
  const safe = escapeHtml(name.trim() || "there");
  const safePlan = escapeHtml(plan);
  return page(
    "Smartcall payment confirmed",
    `Hello ${safe}. A ${safePlan} subscription payment was confirmed. This is a payment confirmation, not a GST tax invoice. GST is not added. Razorpay remains the payment record.`,
  );
}

export function cancellationAcceptedEmail(name: string, effectiveAt: Date) {
  const safe = escapeHtml(name.trim() || "there");
  const when = escapeHtml(effectiveAt.toISOString());
  return page(
    "Smartcall cancellation accepted",
    `Hello ${safe}. The payment provider accepted cancellation at the end of the current paid period. Paid access continues until ${when}. This is not a refund.`,
  );
}

export function refundStatusEmail(name: string, status: string) {
  const safe = escapeHtml(name.trim() || "there");
  const safeStatus = escapeHtml(status);
  return page(
    "Smartcall refund request updated",
    `Hello ${safe}. Your refund request status is now ${safeStatus}. No processing time is promised.`,
  );
}

export function deletionCompletedEmail(name: string) {
  const safe = escapeHtml(name.trim() || "there");
  return page(
    "Smartcall workspace deleted",
    `Hello ${safe}. The workspace deletion you confirmed has been completed. Suppression and audit records needed to honor opt-outs are kept.`,
  );
}

export function subscriptionStatusEmail(name: string, status: string) {
  const safe = escapeHtml(name.trim() || "there");
  const safeStatus = escapeHtml(status);
  return page(
    "Smartcall subscription update",
    `Hello ${safe}. Your subscription status is now ${safeStatus}.`,
  );
}

export function contactInboxEmail(input: { name: string; email: string; subject: string; message: string }) {
  return {
    subject: `Smartcall contact: ${input.subject}`.slice(0, 140),
    html: `<p>From ${escapeHtml(input.name)} (${escapeHtml(input.email)})</p><p>${escapeHtml(input.message)}</p>`,
    text: `From ${input.name} (${input.email})\n\n${input.message}`,
  };
}
