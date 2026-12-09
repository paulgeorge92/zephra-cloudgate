import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { logRoute } from '../http-logging';
import { activeRequest, logServerError } from '../server-logging';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    const exceptionResponse =
      exception instanceof HttpException ? exception.getResponse() : null;

    const body = typeof exceptionResponse === 'object' && exceptionResponse !== null
      ? exceptionResponse as { message?: string | string[]; error?: string }
      : null;
    const message = body?.message || body?.error || (typeof exceptionResponse === 'string' ? exceptionResponse : 'Internal server error');

    const request = activeRequest();
    if (request) request.route = logRoute(ctx.getRequest<Request>()) ?? request.route;
    const transportError = request?.transportError as { type?: string } | undefined;
    logServerError('Nest.request', transportError ?? exception, { severity: status < 500 ? 'warn' : 'error', httpStatus: status });
    if (response.headersSent) {
      if (!response.writableEnded) response.destroy();
      return;
    }

    response.status(status).json({
      success: false,
      response: null,
      message: transportError?.type === 'entity.parse.failed' ? 'The request body could not be parsed.' : Array.isArray(message) ? message[0] : message,
    });
  }
}
