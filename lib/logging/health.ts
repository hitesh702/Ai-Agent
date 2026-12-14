/**
 * Process health is separate from database health.
 * A database failure does not change the application result, and the report
 * never includes a connection string or an error message.
 */
export type HealthReport = {
  application: "up";
  database: "up" | "down";
};

export async function buildHealthReport(
  ping: () => Promise<void>,
  timeoutMs = 2_000,
): Promise<HealthReport> {
  let database: HealthReport["database"] = "down";
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      ping(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
      }),
    ]);
    database = "up";
  } catch {
    database = "down";
  } finally {
    if (timer) clearTimeout(timer);
  }
  return { application: "up", database };
}
