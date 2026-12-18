import "@/lib/testing/install-node-async-local-storage";
import "@/lib/testing/require-launcher";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRequire } from "node:module";
import { ApiError } from "@/lib/api/errors";
import { registerAccount } from "@/lib/auth/service";
import { prisma } from "@/lib/db";

/**
 * Gives registerAccount the same mutable cookie scope a Server Action would have.
 * The storage object has to be the CommonJS instance Next's `cookies()` closes over.
 */
function withIsolatedRequest<T>(run: () => Promise<T>): Promise<T> {
  const nodeRequire = createRequire(`${process.cwd()}/package.json`);
  const headersPath = nodeRequire.resolve("next/headers.js");
  const localRequire = createRequire(headersPath);
  const storage = localRequire("./dist/server/app-render/work-unit-async-storage.external.js")
    .workUnitAsyncStorage as { run<R>(store: unknown, fn: () => R): R };
  const pageStorage = localRequire("./dist/server/app-render/work-async-storage.external.js")
    .workAsyncStorage as { run<R>(store: unknown, fn: () => R): R };
  const { RequestCookies, ResponseCookies } = localRequire("./dist/server/web/spec-extension/cookies.js") as {
    RequestCookies: new (headers: Headers) => unknown;
    ResponseCookies: new (headers: Headers) => unknown;
  };
  const headers = new Headers();
  const responseCookies = new ResponseCookies(headers);
  const store = {
    type: "request",
    phase: "action",
    implicitTags: { headers: new WeakMap() },
    url: { pathname: "/api/auth/register", search: "" },
    headers,
    cookies: new RequestCookies(headers),
    mutableCookies: responseCookies,
    userspaceMutableCookies: responseCookies,
    rootParams: {},
    resumeDataCache: null,
  };
  const page = { route: "/api/auth/register", forceStatic: false, dynamicShouldError: false };
  return pageStorage.run(page, () => storage.run(store, run));
}

const published = {
  status: "published" as const,
  termsVersion: "2026-12-18",
  privacyVersion: "2026-12-18",
};

describe("registration legal acceptance", () => {
  it("does not store draft acceptance and does not backfill an existing account", async () => {
    const email = `draft-accept-${Date.now()}@example.com`;
    const created = await withIsolatedRequest(() =>
      registerAccount({
        name: "Draft User",
        email,
        password: "password123",
        businessName: "Draft Business",
        ip: null,
        acceptTerms: true,
        acceptPrivacy: true,
        marketingConsent: true,
      }),
    );
    const saved = await prisma.user.findUnique({ where: { id: created.user.id } });
    assert.equal(saved?.termsAcceptedVersion ?? null, null);
    assert.equal(saved?.privacyAcceptedVersion ?? null, null);
    assert.equal(saved?.legalAcceptedAt ?? null, null);
    assert.equal(saved?.marketingConsentAt ?? null, null);
  });

  it("rejects published registration without both acceptances and writes nothing", async () => {
    const email = `reject-accept-${Date.now()}@example.com`;
    await assert.rejects(
      () =>
        registerAccount({
          name: "Reject User",
          email,
          password: "password123",
          businessName: "Reject Business",
          ip: null,
          acceptTerms: true,
          publication: published,
        }),
      (error: unknown) => error instanceof ApiError && error.status === 400,
    );
    assert.equal(await prisma.user.findUnique({ where: { email } }), null);
  });

  it("stores the published version only after both boxes are accepted", async () => {
    const email = `final-accept-${Date.now()}@example.com`;
    const created = await withIsolatedRequest(() =>
      registerAccount({
        name: "Final User",
        email,
        password: "password123",
        businessName: "Final Business",
        ip: null,
        acceptTerms: true,
        acceptPrivacy: true,
        marketingConsent: false,
        publication: published,
      }),
    );
    const saved = await prisma.user.findUnique({ where: { id: created.user.id } });
    assert.equal(saved?.termsAcceptedVersion, "2026-12-18");
    assert.equal(saved?.privacyAcceptedVersion, "2026-12-18");
    assert.ok(saved?.legalAcceptedAt instanceof Date);
    assert.equal(saved?.marketingConsentAt ?? null, null);

    const optedInEmail = `marketing-accept-${Date.now()}@example.com`;
    const optedIn = await withIsolatedRequest(() =>
      registerAccount({
        name: "Marketing User",
        email: optedInEmail,
        password: "password123",
        businessName: "Marketing Business",
        ip: null,
        acceptTerms: true,
        acceptPrivacy: true,
        marketingConsent: true,
        publication: published,
      }),
    );
    const opted = await prisma.user.findUnique({ where: { id: optedIn.user.id } });
    assert.ok(opted?.marketingConsentAt instanceof Date);
    assert.equal(opted?.termsAcceptedVersion, published.termsVersion);
  });
});
