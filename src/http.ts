import { isRole, type Role } from "./accounts.ts";

export const MAX_BODY_BYTES = 16 * 1024;

export class HttpError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

export function requireValue(
  condition: unknown,
  status: number,
  message: string,
): asserts condition {
  if (!condition) throw new HttpError(status, message);
}

/** Enforce the limit on the stream, including requests without Content-Length. */
export async function readBody(
  request: Request,
  allowedFields: readonly string[],
): Promise<Record<string, unknown>> {
  const contentType = request.headers.get("content-type")?.split(";")[0]
    .trim().toLowerCase();
  requireValue(
    contentType === "application/json",
    415,
    "Use application/json.",
  );
  const length = request.headers.get("content-length");
  requireValue(
    length === null || Number(length) <= MAX_BODY_BYTES,
    413,
    "Request body is too large.",
  );
  requireValue(request.body, 400, "A JSON object is required.");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new HttpError(413, "Request body is too large.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const data = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
  } catch {
    throw new HttpError(400, "A valid JSON object is required.");
  }
  requireValue(
    body !== null && typeof body === "object" && !Array.isArray(body),
    400,
    "A JSON object is required.",
  );
  for (const key of Object.keys(body)) {
    requireValue(allowedFields.includes(key), 400, `Unknown field: ${key}.`);
  }
  return body as Record<string, unknown>;
}

export function text(value: unknown, label: string, maxLength: number): string {
  requireValue(typeof value === "string", 400, `${label} must be a string.`);
  const result = value.trim();
  requireValue(
    result.length > 0 && result.length <= maxLength,
    400,
    `${label} must contain between 1 and ${maxLength} characters.`,
  );
  return result;
}

export function nullableText(
  value: unknown,
  label: string,
  maxLength: number,
): string | null {
  return value === null ? null : text(value, label, maxLength);
}

export function email(value: unknown): string {
  const result = text(value, "Email", 254).toLowerCase();
  requireValue(
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(result),
    400,
    "A valid email is required.",
  );
  return result;
}

export function password(value: unknown): string {
  requireValue(
    typeof value === "string" && value.length >= 12 && value.length <= 128,
    400,
    "Password must contain between 12 and 128 characters.",
  );
  return value;
}

export function role(value: unknown): Role {
  requireValue(isRole(value), 400, "Role must be viewer, editor or admin.");
  return value;
}

export function boolean(value: unknown, label: string): boolean {
  requireValue(typeof value === "boolean", 400, `${label} must be a boolean.`);
  return value;
}
