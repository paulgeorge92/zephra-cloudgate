import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { HttpExceptionFilter } from './shared/filters/http-exception.filter';
import { createServerLogoStorage } from './setup/server-logo';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  // Apply global exception filter
  app.useGlobalFilters(new HttpExceptionFilter());

  // Enable CORS with detailed configuration to ensure Authorization header is allowed
  app.enableCors({
    origin: true,
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept'],
  });

  // Set global prefix
  app.setGlobalPrefix('api/v1');

  app.use('/uploads', createServerLogoStorage().router());

  const port = Number(process.env.BACKEND_PORT) || 5000;
  await app.listen(port);
  console.log(`Backend running on port ${port} with prefix /api/v1`);
}
bootstrap();
