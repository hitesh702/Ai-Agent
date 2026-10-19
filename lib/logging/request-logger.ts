
import { randomUUID } from "node:crypto";
import { logger } from "./logger";

export async function withRequestLogger(
  request: Request,
  handler: (request: Request) => Promise<Response>,
): Promise<Response> {
  const requestId = randomUUID();
  const startedAt = Date.now();
  const url = new URL(request.url);

  const context = {
    requestId,
    method: request.method,
    path: url.pathname,
  };

  logger.info("HTTP request started", context);

  try {
    const response = await handler(request);
    const durationMs = Date.now() - startedAt;

    logger.info("HTTP request completed", {
      ...context,
      statusCode: response.status,
      durationMs,
    });

    // Request ID is returned to the caller for troubleshooting.
    const headers = new Headers(response.headers);
    headers.set("x-request-id", requestId);

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  } catch (error: unknown) {
    const durationMs = Date.now() - startedAt;

    logger.error("HTTP request failed", {
      ...context,
      durationMs,
      error:
        error instanceof Error ? error.message : "Unknown error",
    });

    throw error;
  }
}
