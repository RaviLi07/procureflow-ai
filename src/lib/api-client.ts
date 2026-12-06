import type { ApiMeta, ApiResponse } from "@/lib/contracts/api";
import { ERROR_CODES, type ErrorCode } from "@/lib/contracts/enums";

export class ApiClientError extends Error {
  public readonly code: ErrorCode | string;
  public readonly status: number;
  public readonly details?: unknown;
  public readonly requestId?: string;

  constructor(options: {
    message: string;
    code: ErrorCode | string;
    status: number;
    details?: unknown;
    requestId?: string;
  }) {
    super(options.message);
    this.name = "ApiClientError";
    this.code = options.code;
    this.status = options.status;
    this.details = options.details;
    this.requestId = options.requestId;
  }
}

export interface ApiFetchOptions extends Omit<RequestInit, "body"> {
  body?: BodyInit | null;
  json?: unknown;
}

export function isUnauthorizedError(error: unknown): boolean {
  if (error instanceof ApiClientError) {
    return (
      error.status === 401 ||
      error.code === ERROR_CODES.UNAUTHORIZED ||
      error.code === ERROR_CODES.SESSION_EXPIRED
    );
  }
  return false;
}

export function extractCollection<T>(
  payload: unknown,
  keys: string[] = ["items", "data", "records", "rows"]
): T[] {
  if (Array.isArray(payload)) {
    return payload as T[];
  }
  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    for (const key of keys) {
      if (Array.isArray(record[key])) {
        return record[key] as T[];
      }
    }
  }
  return [];
}

async function performFetch<T>(
  url: string,
  options: ApiFetchOptions = {}
): Promise<{ data: T; meta: ApiMeta }> {
  const { json, body, headers: customHeaders, ...rest } = options;

  const headers = new Headers(customHeaders);
  if (!headers.has("Accept")) {
    headers.set("Accept", "application/json");
  }

  let resolvedBody = body;
  if (json !== undefined) {
    resolvedBody = JSON.stringify(json);
    if (!headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
  } else if (typeof body === "string" && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  let response: Response;
  try {
    response = await fetch(url, {
      ...rest,
      headers,
      body: resolvedBody,
      credentials: "include",
    });
  } catch (err) {
    throw new ApiClientError({
      message: err instanceof Error ? err.message : "Network request failed.",
      code: ERROR_CODES.INTERNAL_ERROR,
      status: 0,
    });
  }

  const contentType = response.headers.get("content-type") ?? "";
  let parsed: ApiResponse<T> | null = null;

  if (contentType.includes("application/json")) {
    try {
      parsed = (await response.json()) as ApiResponse<T>;
    } catch {
      parsed = null;
    }
  }

  if (!response.ok || !parsed || !parsed.success) {
    if (parsed && !parsed.success && parsed.error) {
      throw new ApiClientError({
        message: parsed.error.message || `Request failed with status ${response.status}`,
        code: parsed.error.code || ERROR_CODES.INTERNAL_ERROR,
        status: response.status,
        details: parsed.error.details,
        requestId: parsed.error.requestId,
      });
    }

    throw new ApiClientError({
      message: response.statusText || `Request failed with status ${response.status}`,
      code:
        response.status === 401
          ? ERROR_CODES.UNAUTHORIZED
          : response.status === 403
            ? ERROR_CODES.FORBIDDEN
            : response.status === 404
              ? ERROR_CODES.NOT_FOUND
              : ERROR_CODES.INTERNAL_ERROR,
      status: response.status,
    });
  }

  return {
    data: parsed.data,
    meta: parsed.meta,
  };
}

export async function apiFetch<T>(url: string, options: ApiFetchOptions = {}): Promise<T> {
  const result = await performFetch<T>(url, options);
  return result.data;
}

export async function apiFetchWithMeta<T>(
  url: string,
  options: ApiFetchOptions = {}
): Promise<{ data: T; meta: ApiMeta }> {
  return performFetch<T>(url, options);
}
