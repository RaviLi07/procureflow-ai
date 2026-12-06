import { NextResponse } from "next/server";
import crypto from "node:crypto";
import { ZodError } from "zod";
import { ERROR_CODES, type ErrorCode } from "@/lib/contracts/enums";

export class AppError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly statusCode: number = 400,
    public readonly details?: unknown
  ) {
    super(message);
    this.name = "AppError";
  }
}

export function getRequestId(req?: Request): string {
  const existing = req?.headers.get("x-request-id");
  return existing && existing.trim().length > 0 ? existing : `req_${crypto.randomUUID()}`;
}

export function ok<T>(
  data: T,
  options?: {
    status?: number;
    requestId?: string;
    pagination?: { page: number; pageSize: number; total: number };
  }
) {
  return NextResponse.json(
    {
      success: true,
      data,
      meta: {
        requestId: options?.requestId ?? `req_${crypto.randomUUID()}`,
        timestamp: new Date().toISOString(),
        ...(options?.pagination ? { pagination: options.pagination } : {}),
      },
    },
    { status: options?.status ?? 200 }
  );
}

export function fail(
  error: unknown,
  requestId: string = `req_${crypto.randomUUID()}`
) {
  if (error instanceof AppError) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: error.code,
          message: error.message,
          details: error.details,
          requestId,
        },
      },
      { status: error.statusCode }
    );
  }
  if (error instanceof ZodError) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: ERROR_CODES.VALIDATION_ERROR,
          message: "Request validation failed.",
          details: error.flatten(),
          requestId,
        },
      },
      { status: 400 }
    );
  }
  const message = error instanceof Error ? error.message : "Unexpected internal server error.";
  return NextResponse.json(
    {
      success: false,
      error: {
        code: ERROR_CODES.INTERNAL_ERROR,
        message,
        requestId,
      },
    },
    { status: 500 }
  );
}
