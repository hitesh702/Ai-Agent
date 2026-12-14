/**
 * Guard for integration tests.
 *
 * Tests must set TEST_MONGODB_URI to a database whose name is not `callai`.
 * This never reads MONGODB_URI and never connects. The caller assigns the
 * checked URI to MONGODB_URI before importing the database client.
 */
export function databaseNameFromUri(uri: string): string {
  let pathname: string;
  try {
    pathname = new URL(uri).pathname;
  } catch {
    throw new Error("TEST_MONGODB_URI is not a valid MongoDB URL.");
  }
  return decodeURIComponent(pathname.replace(/^\//, "").split("/")[0] ?? "");
}

export function assertIsolatedTestDatabase() {
  const uri = process.env.TEST_MONGODB_URI?.trim() ?? "";
  if (!uri) {
    throw new Error(
      "TEST_MONGODB_URI is unset. Integration tests refuse to use MONGODB_URI. " +
        "Start a separate mongod and set TEST_MONGODB_URI to a database other than callai, " +
        "for example mongodb://127.0.0.1:27991/callai_stage2_test.",
    );
  }
  const name = databaseNameFromUri(uri);
  if (!name || name.toLowerCase() === "callai") {
    throw new Error(
      `Refusing database "${name || "(missing)"}". Integration tests must use a dedicated database and must not use callai.`,
    );
  }
  process.env.MONGODB_URI = uri;
  return { uri, name };
}
