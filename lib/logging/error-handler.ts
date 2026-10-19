
import { NextResponse } from "next/server";
import { logger } from "../logging/logger";

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly isOperational: boolean;

  constructor(
    message: string,
    statusCode = 500,
    code = "INTERNAL_SERVER_ERROR",
    isOperational = true,
  ) {
    super(message);

    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
    this.isOperational = isOperational;

    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function handleError(error: unknown): NextResponse {
  if (error instanceof AppError) {
    logger.warn("Application error", {
      errorCode: error.code,
      statusCode: error.statusCode,
      message: error.message,
    });

    return NextResponse.json(
      {
        success: false,
        error: {
          code: error.code,
          message: error.message,
        },
      },
      { status: error.statusCode },
    );
  }

  const internalError =
    error instanceof Error ? error : new Error("Unknown error");

  logger.error("Unhandled server error", {
    errorName: internalError.name,
    errorMessage: internalError.message,
    stack: internalError.stack,
  });

  return NextResponse.json(
    {
      success: false,
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message: "Something went wrong. Please try again later.",
      },
    },
    { status: 500 },
  );
}

