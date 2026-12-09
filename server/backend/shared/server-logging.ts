import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { writeSync } from 'node:fs';

export interface RequestDiagnostics {
  id: string;
  method: string;
  startedAt: number;
  route?: string;
  handler?: string;
  reported?: boolean;
  transportError?: unknown;
}

interface LogScope {
  request?: RequestDiagnostics;
  job?: { id: string; action: string };
  seen: WeakSet<object>;
}

interface FailureContext {
  severity?: 'error' | 'warn';
  httpStatus?: number;
  provider?: string;
  stage?: string;
  part?: number;
  bytes?: number;
  providerStatus?: number;
  providerCode?: string | number;
}

type ErrorInfo = {
  name: string;
  message: string;
  code?: string;
  stack?: string;
  status?: number;
  providerRequestId?: string;
  providerErrors?: { code?: number; message?: string }[];
  cause?: ErrorInfo;
  errors?: ErrorInfo[];
};

const scopes = new AsyncLocalStorage<LogScope>();
const protectedValues = new WeakMap<object, string[]>();
const sensitiveEnv = /(?:PASSWORD|PASSWD|SECRET|TOKEN|AUTH_KEY|API_KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIAL)/i;
export const requestHeader = 'X-Request-ID';

export function runWithRequest<T>(request: RequestDiagnostics, work: () => T): T {
  return scopes.run({ request, seen: new WeakSet() }, work);
}

export function activeRequest() {
  return scopes.getStore()?.request;
}

export function runWithJob<T>(action: string, work: () => T, id: string = randomUUID()): T {
  return scopes.run({ request: activeRequest(), job: { action, id }, seen: new WeakSet() }, work);
}

export function outsideLogScope<T>(work: () => T): T {
  return scopes.exit(work);
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined;
}

export function protectError<T>(error: T, secrets: readonly unknown[]): T {
  const value = record(error);
  if (value) {
    const supplied = secrets.filter((secret): secret is string => typeof secret === 'string' && !!secret);
    if (supplied.length) protectedValues.set(value, [...protectedValues.get(value) ?? [], ...supplied]);
  }
  return error;
}

function redact(value: string, secrets: readonly string[], limit: number) {
  let result = value;
  for (const secret of secrets) {
    if (secret) result = result.replaceAll(secret, '[redacted]');
  }
  return result
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '[redacted authorization]')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+\b/g, '[redacted token]')
    .replace(/\b\d{1,20}:[A-Za-z0-9_-]{20,100}\b/g, '[redacted bot token]')
    .replace(/(["']?\b(?:authorization|set-cookie|cookie|x-auth-key|x-auth-email|x-cloudgate-update-proof|api[-_ ]?key|password|passwd|client[-_ ]?secret|secret|proof|access[-_ ]?token|refresh[-_ ]?token|bot[-_ ]?token|token)\b["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\r\n,}]+)/gi, '$1[redacted]')
    .replace(/\b([a-z][a-z\d+.-]*:\/\/)([^\s/?#<>"']+)([^\s<>"']*)/gi, (_, scheme: string, authority: string, suffix: string) =>
      `${scheme}${authority.slice(authority.lastIndexOf('@') + 1)}${suffix.replace(/[?#].*$/, '?[redacted]')}`)
    .replace(/\b(Cannot (?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)) \/\S*/g, '$1 [unmatched path]')
    .slice(0, limit);
}

function statusCode(value: unknown) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599 ? value : undefined;
}

function errorText(source: Record<string, unknown> | undefined, fallback: unknown) {
  const message = source?.message ?? fallback;
  const stack = source?.stack;
  let detail: string | undefined;
  if (source?.type === 'entity.parse.failed') detail = 'The request body could not be parsed.';
  else if (typeof source?.name === 'string' && /^PrismaClient\w*Error$/.test(source.name) && typeof message === 'string') {
    const paragraphs = message.trim().split(/\r?\n\s*\r?\n/);
    const lead = paragraphs[0].split(/\r?\n/, 1)[0];
    const reason = paragraphs.at(-1);
    // Prisma can print the complete submitted input between its invocation header and reason.
    if (paragraphs.length > 1 && /^Invalid .+ invocation/.test(lead)) {
      detail = reason && /^(?:Argument|Unknown|Invalid|The|Unique|Foreign|Error|Expected|Raw query|Inconsistent)\b/i.test(reason)
        ? `${lead}\n${reason}` : lead;
    }
  }
  if (detail === undefined) return { message, stack };
  return { message: detail, stack: typeof stack === 'string' ? stack.split('\n').filter(line => /^\s+at /.test(line)).join('\n') : undefined };
}

function describe(error: unknown, secrets: string[], depth = 0): ErrorInfo {
  const source = record(error);
  const text = (value: unknown, length: number) => typeof value === 'string' ? redact(value, secrets, length) : undefined;
  const response = record(source?.response);
  const metadata = record(source?.$metadata);
  const headers = record(response?.headers);
  const data = record(response?.data);
  const { message, stack } = errorText(source, error);
  const providerErrors = Array.isArray(data?.errors) ? data.errors.slice(0, 3).flatMap(value => {
    const item = record(value);
    const code = typeof item?.code === 'number' && Number.isSafeInteger(item.code) ? item.code : undefined;
    const message = text(item?.message, 500);
    return code !== undefined || message ? [{ code, message }] : [];
  }) : undefined;
  return {
    name: text(source?.name, 100) || (source && !(error instanceof Error) ? 'ReportedFailure' : 'Error'),
    message: text(message, 2_000) ||
      (typeof error === 'number' || typeof error === 'boolean' ? String(error) : 'Server operation failed.'),
    code: typeof source?.code === 'number' ? String(source.code) : text(source?.code ?? source?.networkCode, 100),
    stack: text(stack, 12_000),
    status: statusCode(source?.status ?? source?.statusCode ?? source?.responseCode ?? metadata?.httpStatusCode ?? response?.status),
    providerRequestId: text(metadata?.requestId ?? headers?.['cf-ray'] ?? headers?.['x-request-id'] ?? headers?.['x-amz-request-id'], 160),
    providerErrors,
    cause: depth < 4 && source?.cause !== undefined ? describe(source.cause, secrets, depth + 1) : undefined,
    errors: depth < 2 && error instanceof AggregateError ? error.errors.slice(0, 3).map(item => describe(item, secrets, depth + 1)) : undefined,
  };
}

function relatedErrors(error: unknown, depth = 0): object[] {
  const value = record(error);
  if (!value) return [];
  return depth < 4 ? [value, ...relatedErrors(value.cause, depth + 1),
    ...(error instanceof AggregateError ? error.errors.slice(0, 3).flatMap(item => relatedErrors(item, depth + 1)) : [])] : [value];
}

function failureLine(action: string, error: unknown, context: FailureContext, force = false) {
  const scope = scopes.getStore();
  const request = scope?.request;
  if (request) request.reported = true;
  const linked = relatedErrors(error);
  if (!force && linked.some(item => scope?.seen.has(item))) return undefined;
  for (const item of linked) scope?.seen.add(item);
  const secrets = [...Object.entries(process.env).flatMap(([name, value]) => sensitiveEnv.test(name) && value ? [value] : []),
    ...linked.flatMap(item => protectedValues.get(item) ?? [])].sort((a, b) => b.length - a.length);

  return JSON.stringify({
    timestamp: new Date().toISOString(), level: context.severity ?? 'error', event: 'server_error', pid: process.pid,
    action: redact(action, secrets, 200), requestId: request?.id, method: request?.method, route: request?.route,
    handler: request?.handler, elapsedMs: request ? Math.max(0, Date.now() - request.startedAt) : undefined,
    jobId: scope?.job?.id, job: scope?.job?.action, httpStatus: statusCode(context.httpStatus),
    provider: context.provider, stage: context.stage, part: context.part, bytes: context.bytes,
    providerStatus: statusCode(context.providerStatus), providerCode: typeof context.providerCode === 'string'
      ? redact(context.providerCode, secrets, 100) : context.providerCode,
    error: describe(error, secrets),
  });
}

export function logServerError(action: string, error: unknown, context: FailureContext = {}) {
  try {
    const line = failureLine(action, error, context);
    if (line) (context.severity === 'warn' ? console.warn : console.error)(line);
  } catch {
    console.error(JSON.stringify({ timestamp: new Date().toISOString(), level: 'error', event: 'server_log_failure' }));
  }
}

export function logFatalServerError(action: string, error: unknown): never {
  try {
    const line = failureLine(action, error, {}, true);
    if (line) writeSync(2, line + '\n');
  } catch {
    try { writeSync(2, '{"level":"error","event":"server_fatal_error"}\n'); } catch { /* stderr is unavailable */ }
  }
  process.exit(1);
}

export function installFatalServerLogging(action: string) {
  process.setSourceMapsEnabled(true);
  process.once('uncaughtException', (error, origin) => logFatalServerError(`${action}.${origin}`, error));
  process.once('unhandledRejection', error => logFatalServerError(`${action}.unhandledRejection`, error));
}
