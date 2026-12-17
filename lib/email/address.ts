/** Reject header injection and addresses the mailer cannot deliver. */
export function isDeliverableAddress(value: string): boolean {
  const address = value.trim();
  if (address.length < 3 || address.length > 254) return false;
  if (/[\r\n]/.test(address) || /\s/.test(address)) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address);
}

/** Reads the mailbox from either `name@host` or `Name <name@host>`. */
export function addressFromHeader(value: string): string {
  const trimmed = value.trim();
  const wrapped = trimmed.match(/<([^<>]+)>\s*$/);
  return (wrapped?.[1] ?? trimmed).trim();
}
