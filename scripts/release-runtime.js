/* eslint-disable @typescript-eslint/no-require-imports -- Runtime for an extracted release. */
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const dotenv = require('dotenv');

const root = path.resolve(__dirname, '..');
process.chdir(root);
const envFile = path.join(root, '.env');
const action = process.argv[2];
if (!['win32', 'linux'].includes(process.platform) || process.arch !== 'x64' || Number(process.versions.node.split('.')[0]) < 22) {
  throw new Error('CloudGate requires Windows or Linux x64 and Node.js 22 or later.');
}

function run(script, args, env) {
  const result = spawnSync(process.execPath, [script, ...args], { cwd: root, stdio: 'inherit', env, windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Release setup failed at ' + script);
}

if (action === 'provision') {
  const values = {
    NODE_ENV: 'production', HOST: '127.0.0.1', PORT: '3000',
    DATABASE_URL: 'file:./data/data.db', UPLOADS_DIR: './data/uploads',
    JWT_SECRET: randomBytes(32).toString('hex'), ENCRYPTION_KEY: randomBytes(16).toString('hex'),
  };
  fs.writeFileSync(envFile, Object.entries(values).map(([key, value]) => key + '=' + value).join('\n') + '\n', {
    flag: 'wx', mode: 0o600,
  });
  fs.mkdirSync(values.UPLOADS_DIR, { recursive: true });
  const env = { ...process.env, ...values };
  run('node_modules/prisma/build/index.js', ['generate', '--schema', 'prisma/schema.prisma'], env);
  run('scripts/init-sqlite.js', [], env);
} else if (action === 'start') {
  if (!fs.existsSync(envFile)) throw new Error('Run the CloudGate installer to create the local configuration.');
  const config = dotenv.parse(fs.readFileSync(envFile));
  for (const [key, value] of Object.entries(config)) process.env[key] ??= value;
  process.env.NODE_ENV = 'production';
  run('scripts/init-sqlite.js', [], process.env);
  require('../dist-server/server/index.js');
} else {
  throw new Error('Choose provision or start.');
}
