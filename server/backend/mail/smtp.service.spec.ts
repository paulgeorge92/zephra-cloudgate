import assert from 'node:assert/strict';
import { createServer, type Socket } from 'node:net';
import { test } from 'node:test';
import type { CloudflareService } from '../cloudflare/cloudflare.service';
import type { PrismaService } from '../prisma.service';
import { SetupService } from '../setup/setup.service';
import { encrypt } from '../utils/crypto.util';
import { SmtpService } from './smtp.service';

test('SMTP uses the saved instance name, tests draft settings without saving, and requires STARTTLS when selected', async t => {
  const commands: string[] = [];
  const messages: string[] = [];
  const sockets = new Set<Socket>();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.setEncoding('utf8');
    socket.write('220 test.mail SMTP test\r\n');
    let pending = '';
    let body: string[] | undefined;
    socket.on('data', chunk => {
      pending += chunk;
      const lines = pending.split('\r\n');
      pending = lines.pop() ?? '';
      for (const line of lines) {
        if (body) {
          if (line === '.') {
            messages.push(body.join('\n'));
            body = undefined;
            socket.write('250 accepted\r\n');
          } else body.push(line);
          continue;
        }
        commands.push(line);
        if (line.startsWith('EHLO')) socket.write('250-test.mail\r\n250 AUTH PLAIN\r\n');
        else if (line.startsWith('AUTH PLAIN')) socket.write('235 authenticated\r\n');
        else if (line.startsWith('MAIL FROM') || line.startsWith('RCPT TO')) socket.write('250 accepted\r\n');
        else if (line === 'DATA') { body = []; socket.write('354 send data\r\n'); }
        else if (line === 'STARTTLS') socket.write('454 TLS unavailable\r\n');
        else if (line === 'QUIT') socket.end('221 bye\r\n');
      }
    });
  });
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    return new Promise<void>(resolve => server.close(() => resolve()));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const listening = server.address();
  assert.ok(listening && typeof listening !== 'string');
  const settings = { host: '127.0.0.1', port: listening.port, username: 'login@smtp.example.test',
    encryption: 'NONE' as 'NONE' | 'TLS', sender: 'sender@example.test', encryptedPassword: encrypt('test-password') };
  const config = {
    smtp_host: settings.host, smtp_port: String(settings.port), smtp_user: settings.username, smtp_enc: settings.encryption,
    smtp_from: settings.sender, smtp_pass: settings.encryptedPassword,
    server_profile: JSON.stringify({ name: 'Zephra Office', logoUrl: '/logo.png' }),
  };
  const database = { configuration: {
    count: async () => Object.keys(config).length,
    findMany: async () => Object.entries(config).map(([name, value]) => ({ name, value })),
  } } as unknown as PrismaService;
  const setup = new SetupService(database, {} as CloudflareService);
  const smtp = new SmtpService(setup);

  await smtp.sendGrant('staff@example.test', { name: 'Example app', link: new URL('https://app.example.test/'), privateAccess: false });
  assert.ok(commands.includes('MAIL FROM:<sender@example.test>'));
  assert.ok(commands.includes('RCPT TO:<staff@example.test>'));
  assert.ok(commands.includes('AUTH PLAIN ' + Buffer.from('\0login@smtp.example.test\0test-password').toString('base64')));
  assert.match(messages[0], /^From: Zephra Office <sender@example.test>$/m);
  assert.match(messages[0], /Example app/);
  assert.match(messages[0], /https:\/\/app\.example\.test\//);
  assert.match(messages[0], /Content-Type: multipart\/alternative/i);
  assert.match(messages[0], /Content-Type: text\/plain/i);
  assert.match(messages[0], /Content-Type: text\/html/i);
  assert.match(messages[0], /Content-Type: image\/png/i);
  assert.match(messages[0], /Content-ID: <instance-logo@cloudgate>/i);

  commands.length = 0;
  await smtp.test('admin@example.test', { ...settings, sender: 'draft@example.test', username: 'draft-login', password: 'draft-pass' });
  assert.ok(commands.includes('MAIL FROM:<draft@example.test>'));
  assert.ok(commands.includes('RCPT TO:<admin@example.test>'));
  assert.ok(commands.includes('AUTH PLAIN ' + Buffer.from('\0draft-login\0draft-pass').toString('base64')));
  assert.match(messages[1], /^From: Zephra Office <draft@example.test>$/m);
  assert.match(messages[1], /Content-Type: text\/html/i);
  assert.match(messages[1], /SMTP test succeeded/);
  assert.equal(settings.sender, 'sender@example.test');

  commands.length = 0;
  await smtp.test('admin@example.test', { ...settings, sender: 'another@example.test', password: '' });
  assert.ok(commands.includes('AUTH PLAIN ' + Buffer.from('\0login@smtp.example.test\0test-password').toString('base64')));
  assert.match(messages[2], /^From: Zephra Office <another@example.test>$/m);
  commands.length = 0;
  await assert.rejects(smtp.test('admin@example.test', { ...settings, username: 'draft-login', password: '' }), /Enter the SMTP password/);
  assert.equal(commands.length, 0);

  await assert.rejects(smtp.test('admin@example.test', { ...settings, encryption: 'TLS', password: 'draft-pass' }), /SMTP 454|check the host/i);
  assert.ok(commands.includes('STARTTLS'));
  assert.ok(!commands.some(command => command.startsWith('AUTH')));

  commands.length = 0;
  await smtp.sendNotification('admin@example.test', 'CloudGate Gateway import failed', 'One DNS window was skipped.');
  assert.ok(commands.includes('MAIL FROM:<sender@example.test>'));
  assert.ok(commands.includes('RCPT TO:<admin@example.test>'));
  assert.match(messages[3], /^From: Zephra Office <sender@example.test>$/m);
  assert.match(messages[3], /^Subject: CloudGate Gateway import failed$/m);
  assert.match(messages[3], /One DNS window was skipped/);
  assert.match(messages[3], /Content-Type: text\/html/i);
});
