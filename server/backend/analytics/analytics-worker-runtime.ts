import { extname, join } from 'node:path';

// Next.js installs a require hook in the shared development process. Resolving an
// extensionless TypeScript worker through that hook can fail even though the file
// exists. A built server runs the sibling JavaScript worker instead.
export function analyticsWorkerRuntime() {
  const source = extname(__filename) === '.ts';
  return {
    path: join(__dirname, source ? 'analytics-worker.ts' : 'analytics-worker.js'),
    execArgv: source ? ['--require', 'ts-node/register/transpile-only'] : [],
  };
}
