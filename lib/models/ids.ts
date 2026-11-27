import { randomBytes } from "node:crypto";

/** Prisma used cuid(); keep a compact unique string compatible with `idSchema`. */
export function createId(): string {
  return `c${Date.now().toString(36)}${randomBytes(8).toString("hex")}`;
}
