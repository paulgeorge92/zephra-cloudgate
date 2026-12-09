import 'reflect-metadata';
import * as dotenv from 'dotenv';
import express from 'express';
import * as http from 'http';
import * as next from 'next';
import * as path from 'path';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './backend/app.module';
import { HttpExceptionFilter } from './backend/shared/filters/http-exception.filter';
import { createServerLogoStorage } from './backend/setup/server-logo';
import { pm2Maintenance } from './backend/updates/update-worker';
import { expressFailureHandler, HttpLoggingInterceptor, LoggingExpressAdapter, requestDiagnostics, ServerNestLogger } from './backend/shared/http-logging';
import { installFatalServerLogging, logFatalServerError } from './backend/shared/server-logging';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), '..', '.env') });
installFatalServerLogging('CloudGate.runtime');

const dev = process.env.NODE_ENV !== 'production';
const hostname = process.env.HOST || '0.0.0.0';
const port = Number(process.env.PORT || process.env.FRONTEND_PORT || 3000);

async function bootstrap() {
  const server = express();
  const apiServer = express();
  server.use(requestDiagnostics);
  const nextApp = next.default({ dev, hostname, port });
  const nextHandler = nextApp.getRequestHandler();

  await nextApp.prepare();

  const nestApp = await NestFactory.create(AppModule, new LoggingExpressAdapter(apiServer), {
    logger: new ServerNestLogger({ logLevels: ['error', 'warn', 'log'] }),
    abortOnError: false,
  });
  nestApp.useGlobalFilters(new HttpExceptionFilter());
  nestApp.useGlobalInterceptors(new HttpLoggingInterceptor());
  nestApp.setGlobalPrefix('v1');
  await nestApp.init();

  server.use((req, res, proceed) => {
    if (req.method === 'GET' && ['/api/v1/updates/health', '/api/v1/updates/status'].includes(req.path)) return proceed();
    if (!pm2Maintenance()) return proceed();
    res.set('Retry-After', '3').status(503).json({ success: false, message: 'CloudGate is applying an update. Try again shortly.' });
  });
  server.use('/uploads', createServerLogoStorage().router());
  server.use('/api', apiServer);
  server.all(/.*/, (req, res) => nextHandler(req, res));
  server.use(expressFailureHandler);

  const httpServer = http.createServer(server).listen(port, hostname, () => {
    console.log(`Zephra CloudGate running at http://${hostname}:${port}`);
    console.log('API available under /api/v1');
  });
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    httpServer.close(async () => {
      try {
        await nestApp.close();
        await nextApp.close();
        process.exit(0);
      } catch (error) {
        logFatalServerError('CloudGate.shutdown', error);
      }
    });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  if (process.env.pm_id) process.on('message', message => { if (message === 'shutdown') shutdown(); });
}

bootstrap().catch((error) => {
  logFatalServerError('CloudGate.bootstrap', error);
});
