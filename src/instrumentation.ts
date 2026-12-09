import type { Instrumentation } from 'next';

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { activeRequest, logServerError, requestHeader, runWithRequest } = await import('@shared/server-logging');
  const action = `Next.${context.routeType}`;
  const report = () => logServerError(action, error, { stage: context.routePath });
  const id = request.headers[requestHeader.toLowerCase()];
  if (activeRequest() || typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) report();
  else runWithRequest({ id, method: request.method, startedAt: Date.now(), route: context.routePath }, report);
};
