import bcrypt from "bcryptjs";
import { z } from "zod";

const ROUNDS = 12;

export const MIN_PASSWORD_LENGTH = 8;
/** bcrypt only uses the first 72 bytes, so longer passwords are rejected instead of silently cut. */
export const MAX_PASSWORD_BYTES = 72;

export const passwordSchema = z
  .string()
  .min(MIN_PASSWORD_LENGTH, `Password must be at least ${MIN_PASSWORD_LENGTH} characters`)
  .refine(
    (value) => Buffer.byteLength(value, "utf8") <= MAX_PASSWORD_BYTES,
    "Password is too long (maximum 72 characters)",
  );

/** Login only checks presence + a sane upper bound; strength rules apply at registration. */
export const loginPasswordSchema = z
  .string()
  .min(1, "Password is required")
  .max(200, "Password is too long");

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, ROUNDS);
}

export async function verifyPassword(
  password: string,
  passwordHash: string,
): Promise<boolean> {
  return bcrypt.compare(password, passwordHash);
}

let dummyHash: Promise<string> | null = null;

/**
 * A real bcrypt hash used when the email does not exist, so a failed login takes
 * the same time either way and cannot reveal which emails have accounts.
 */
export function getDummyPasswordHash(): Promise<string> {
  dummyHash ??= bcrypt.hash("callai-login-timing-equalizer", ROUNDS);
  return dummyHash;
}
