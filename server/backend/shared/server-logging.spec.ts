import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { BadGatewayException, Controller, Get, Module, Post, StreamableFile } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import express from 'express';
import { HttpExceptionFilter } from './filters/http-exception.filter';
import { expressFailureHandler, HttpLoggingInterceptor, LoggingExpressAdapter, requestDiagnostics } from './http-logging';
import { logServerError, protectError, requestHeader, runWithJob } from './server-logging';

type Entry = {
  event: string;
  action: string;
  level: string;
  requestId?: string;
  jobId?: string;
  handler?: string;
  route?: string;
  httpStatus?: number;
  error: { message: string; stack: string; cause?: { code: string; message: string; providerRequestId?: string } };
};

@Controller('fixture')
class LoggingFixtureController {
  @Get('upstream')
  upstream() {
    const error = Object.assign(new Error('Origin socket reset'), {
      code: 'ECONNRESET', response: { status: 503, headers: { 'cf-ray': 'fixture-provider-request' } },
    });
    throw new BadGatewayException('Could not complete the request.', { cause: error });
  }

  @Get('fallback')
  fallback() {
    logServerError('LoggingFixtureController.fallback', new Error('Provider lookup timed out'), { provider: 'fixture' });
    return { success: false, message: 'Could not load details.' };
  }

  @Post('parse')
  parse() { return { success: true }; }

  @Get('stream')
  stream() {
    return new StreamableFile(new Readable({
      read() { this.destroy(new Error('Provider download stream reset')); },
    }), { length: 42 });
  }
}

@Module({ controllers: [LoggingFixtureController] })
class LoggingFixtureModule {}

test('server logs keep stacks and cause metadata and exclude captured credentials and SDK payloads', async t => {
  const out = t.mock.method(console, 'error', () => undefined);
  const previous = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'fixture-env-private-secret';
  t.after(() => {
    if (previous === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previous;
  });
  const cause = protectError(Object.assign(new Error('EAI_AGAIN upstream fixture-env-private-secret scoped-cloudflare-key ' +
    'https://alice:private-http-password@provider.example/file?X-Amz-Signature=private-signed-query ' +
    'Authorization: Bearer bearer-secret'), {
    code: 'EAI_AGAIN', config: { headers: { Authorization: 'sdk-credential' }, data: 'ignored-request-payload' },
    response: { status: 503, headers: { 'cf-ray': 'fixture-ray', 'set-cookie': 'ignored-cookie' },
      data: { errors: [{ code: 1000, message: 'Cloud provider is down' }], request: 'ignored-provider-payload' } },
  }), ['scoped-cloudflare-key']);
  await runWithJob('Fixture scheduled sync', async () => {
    await Promise.resolve();
    logServerError('Fixture.sync', new Error('Could not sync', { cause }));
    logServerError('Fixture.rethrow', cause);
  }, 'fixture-job-id');
  assert.equal(out.mock.callCount(), 1);
  const line = String(out.mock.calls[0].arguments[0]);
  const logged = JSON.parse(line) as Entry;
  assert.equal(logged.jobId, 'fixture-job-id');
  assert.equal(logged.action, 'Fixture.sync');
  assert.match(logged.error.stack, /server-logging\.spec/);
  assert.equal(logged.error.cause?.code, 'EAI_AGAIN');
  assert.equal(logged.error.cause?.providerRequestId, 'fixture-ray');
  assert.match(line, /Cloud provider is down/);
  assert.doesNotMatch(line, /fixture-env-private-secret|scoped-cloudflare-key|private-http-password|private-signed-query|bearer-secret|ignored-|sdk-credential/);
});

test('HTTP failures and streams carry the same request ID as the response', async t => {
  const errors = t.mock.method(console, 'error', () => undefined);
  const warnings = t.mock.method(console, 'warn', () => undefined);
  const frontend = express();
  const backend = express();
  frontend.use(requestDiagnostics);
  const app = await NestFactory.create(LoggingFixtureModule, new LoggingExpressAdapter(backend), { logger: false });
  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalInterceptors(new HttpLoggingInterceptor());
  app.setGlobalPrefix('v1');
  await app.init();
  frontend.use('/api', backend);
  frontend.use(expressFailureHandler);
  const server = frontend.listen(0, '127.0.0.1');
  t.after(async () => { server.close(); await app.close(); });
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}/api/v1`;
  const find = (id: string | null) => [...errors.mock.calls, ...warnings.mock.calls]
    .map(call => JSON.parse(String(call.arguments[0])) as Entry).find(entry => entry.requestId === id);

  const [failed, missing] = await Promise.all([
    fetch(`${base}/fixture/upstream`, { headers: { [requestHeader]: 'fake-inbound-id' } }),
    fetch(`${base}/fixture/nonexistent?secret=private-query-value`),
  ]);
  const failedId = failed.headers.get(requestHeader);
  const missingId = missing.headers.get(requestHeader);
  assert.match(failedId ?? '', /^[0-9a-f-]{36}$/);
  assert.notEqual(failedId, missingId);
  assert.equal(failed.status, 502);
  assert.deepEqual(await failed.json(), { success: false, response: null, message: 'Could not complete the request.' });
  const upstream = find(failedId);
  assert.equal(upstream?.handler, 'LoggingFixtureController.upstream');
  assert.equal(upstream?.route, '/api/v1/fixture/upstream');
  assert.equal(upstream?.httpStatus, 502);
  assert.equal(upstream?.error.cause?.message, 'Origin socket reset');
  assert.equal(upstream?.error.cause?.providerRequestId, 'fixture-provider-request');
  assert.equal(missing.status, 404);
  assert.equal(find(missingId)?.level, 'warn');
  assert.doesNotMatch(JSON.stringify(find(missingId)), /private-query-value/);

  const parse = await fetch(`${base}/fixture/parse`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'Z-private-request-payload',
  });
  assert.equal(parse.status, 400);
  const parseError = find(parse.headers.get(requestHeader));
  assert.equal(parseError?.error.name, 'SyntaxError');
  assert.match(parseError?.error.stack ?? '', /at /);
  assert.doesNotMatch(JSON.stringify(parseError), /private-request-payload/);

  const stream = await fetch(`${base}/fixture/stream`);
  assert.equal(stream.status, 400);
  assert.equal(await stream.text(), 'CloudGate could not stream the response.');
  assert.equal(find(stream.headers.get(requestHeader))?.error.message, 'Provider download stream reset');

  const fallback = await fetch(`${base}/fixture/fallback`);
  assert.equal(fallback.status, 200);
  assert.equal(find(fallback.headers.get(requestHeader))?.error.message, 'Provider lookup timed out');
});

test('fatal errors emit a redacted diagnostic and exit with a failing process status', () => {
  const child = spawnSync(process.execPath, ['-r', 'ts-node/register/transpile-only', '-e', `
    const { installFatalServerLogging } = require('./server/backend/shared/server-logging');
    installFatalServerLogging('Fixture.runtime');
    Promise.reject(new Error('Fatal error ' + process.env.JWT_SECRET));
  `], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '', JWT_SECRET: 'private-test-secret', TS_NODE_PROJECT: 'tsconfig.server.json' }, timeout: 10_000 });
  assert.ifError(child.error);
  assert.equal(child.status, 1);
  assert.doesNotMatch(child.stderr, /private-test-secret/);
  const logged = JSON.parse(child.stderr) as Entry;
  assert.equal(logged.action, 'Fixture.runtime.unhandledRejection');
  assert.equal(logged.error.message, 'Fatal error [redacted]');
  assert.match(logged.error.stack, /at /);
});

test('Prisma invocation logs retain the diagnostic reason without printing submitted values', t => {
  const out = t.mock.method(console, 'error', () => undefined);
  const error = new Error('Invalid `prisma.example.create()` invocation:\n\n{\n  sentValue: "private-submitted-payload"\n}\n\nArgument `name` is missing.');
  error.name = 'PrismaClientValidationError';
  logServerError('Fixture.create', error);
  const line = String(out.mock.calls[0].arguments[0]);
  const event = JSON.parse(line) as Entry;
  assert.match(event.error.message, /Argument `name` is missing/);
  assert.match(event.error.stack, /at /);
  assert.doesNotMatch(line, /private-submitted-payload/);
  const payloadOnly = new Error('Invalid `prisma.example.create()` invocation:\n\n{\n  sentValue: "private-submitted-payload"\n}');
  payloadOnly.name = 'PrismaClientValidationError';
  logServerError('Fixture.create', payloadOnly);
  assert.doesNotMatch(String(out.mock.calls[1].arguments[0]), /private-submitted-payload/);
});
