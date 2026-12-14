import { createHash, randomBytes } from "node:crypto";
import { connectMongoDB } from "@/lib/mongodb";
import { UserModel } from "@/lib/models/mongoose";
import { deliverEmail } from "@/lib/email/notify";
import { verificationEmail, welcomeEmail } from "@/lib/email/templates";

const TTL_MS = 24 * 60 * 60 * 1000;

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function sendNewAccountEmails(input: { userId: string; email: string; name: string }) {
  const welcome = welcomeEmail(input.name);
  await deliverEmail({ kind: "welcome", to: input.email, ...welcome });

  const base = process.env.APP_URL?.trim().replace(/\/$/, "");
  if (!base) return;
  const token = randomBytes(32).toString("hex");
  await connectMongoDB();
  await UserModel.updateOne(
    { _id: input.userId },
    {
      $set: {
        emailVerificationTokenHash: hashToken(token),
        emailVerificationExpiresAt: new Date(Date.now() + TTL_MS),
      },
    },
  );
  const message = verificationEmail(input.name, `${base}/verify-email?token=${token}`);
  await deliverEmail({ kind: "verify-email", to: input.email, ...message });
}

export async function confirmEmailToken(token: string): Promise<"confirmed" | "invalid"> {
  if (!/^[a-f0-9]{64}$/i.test(token)) return "invalid";
  await connectMongoDB();
  const updated = await UserModel.findOneAndUpdate(
    {
      emailVerificationTokenHash: hashToken(token),
      emailVerificationExpiresAt: { $gt: new Date() },
    },
    {
      $set: { emailVerifiedAt: new Date() },
      $unset: { emailVerificationTokenHash: "", emailVerificationExpiresAt: "" },
    },
  );
  return updated ? "confirmed" : "invalid";
}
