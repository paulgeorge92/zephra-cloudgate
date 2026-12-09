import { randomUUID } from 'node:crypto';
import { type CallHandler, ConsoleLogger, type ExecutionContext, Injectable, type NestInterceptor, StreamableFile } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import type { ErrorRequestHandler, Request, RequestHandler, Response } from 'express';
import { tap } from 'rxjs';
import { activeRequest, logServerError, type RequestDiagnostics, requestHeader, runWithRequest } from './server-logging';

export class LoggingExpressAdapter extends ExpressAdapter {
  override setErrorHandler(handler: ErrorRequestHandler, prefix?: string) {
    return super.setErrorHandler(((error, request, response, next) => {
      const context = activeRequest();
      if (context) context.transportError = error;
      return handler(error, request, response, next);
    }) as ErrorRequestHandler, prefix);
  }
}

export class ServerNestLogger extends ConsoleLogger {
  override error(message: unknown, ...args: unknown[]) { this.failure('error', message, args); }
  override warn(message: unknown, ...args: unknown[]) { this.failure('warn', message, args); }

  private failure(severity: 'error' | 'warn', message: unknown, args: unknown[]) {
    const last = args.at(-1);
    const source = typeof last === 'string' && /^[\w.-]{1,100}$/.test(last) ? last : undefined;
    const error = [message, ...args].find(item => item instanceof Error) ?? {
      message, stack: args.find(item => typeof item === 'string' && /\n\s+at /.test(item)),
    };
    logServerError(source ? `Nest.${source}` : 'Nest.runtime', error, { severity });
  }
}

export function logRoute(request: Request) {
  const route: unknown = request.route?.path;
  if (typeof route === 'string' && !route.includes('*')) {
    return route.startsWith('/v1/') ? `/api${route}` : route;
  }
  const feature = /^\/api\/v1(?:\/([a-z0-9-]+))?(?:[/?]|$)/.exec(request.originalUrl)?.[1];
  if (feature) return `/api/v1/${feature}/[unmatched route]`;
  return undefined;
}

export const requestDiagnostics: RequestHandler = (request, response, next) => {
  const context: RequestDiagnostics = {
    id: randomUUID(), method: request.method, startedAt: Date.now(), route: logRoute(request),
  };
  request.headers[requestHeader.toLowerCase()] = context.id;
  response.setHeader(requestHeader, context.id);
  response.once('finish', () => {
    if (context.reported || response.statusCode < 400) return;
    runWithRequest(context, () => logServerError('HttpResponse.finish', { message: response.statusMessage || 'HTTP request failed.' }, {
      severity: response.statusCode < 500 ? 'warn' : 'error', httpStatus: response.statusCode,
    }));
  });
  response.once('close', () => {
    if (context.reported || response.writableFinished) return;
    runWithRequest(context, () => logServerError('HttpResponse.close', { message: 'The connection closed before the response finished.' }, {
      severity: 'warn', httpStatus: response.headersSent ? response.statusCode : undefined,
    }));
  });
  runWithRequest(context, next);
};

@Injectable()
export class HttpLoggingInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const request = activeRequest();
    if (!request || context.getType() !== 'http') return next.handle();
    const action = `${context.getClass().name}.${context.getHandler().name}`;
    request.handler = action;
    request.route = logRoute(context.switchToHttp().getRequest<Request>());
    return next.handle().pipe(tap((result: unknown) => {
      if (result instanceof StreamableFile) {
        const response = context.switchToHttp().getResponse<Response>();
        const report = (error: Error) => runWithRequest(request, () => logServerError(`${action}.stream`, error, {
          httpStatus: response.headersSent ? response.statusCode : 400,
        }));
        result.setErrorLogger(report);
        result.setErrorHandler(error => {
          report(error);
          if (response.destroyed) return;
          if (response.headersSent) {
            response.destroy();
            return;
          }
          response.removeHeader('Content-Length');
          response.removeHeader('Content-Disposition');
          response.status(400).type('text/plain').send('CloudGate could not stream the response.');
        });
      } else if (!request.reported && result && typeof result === 'object' && 'success' in result && result.success === false) {
        const message = 'message' in result && typeof result.message === 'string' ? result.message : 'The server returned a failed result.';
        logServerError(action, { message }, { severity: 'warn' });
      }
    }));
  }
}

// Express selects error handlers by their four parameters.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export const expressFailureHandler: ErrorRequestHandler = (error, _request, response, _next) => {
  const status = error?.status ?? error?.statusCode;
  const httpStatus = Number.isInteger(status) && status >= 400 && status <= 599 ? status as number : 500;
  logServerError('Express.request', error, { severity: httpStatus < 500 ? 'warn' : 'error', httpStatus });
  if (response.headersSent) {
    if (!response.writableEnded) response.destroy();
    return;
  }
  response.status(httpStatus).json({ success: false, response: null, message: httpStatus === 500 ? 'Internal server error' : 'The HTTP request could not be processed.' });
};
