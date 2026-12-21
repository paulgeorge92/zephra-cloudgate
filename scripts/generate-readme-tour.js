/* eslint-disable @typescript-eslint/no-require-imports */
const path = require('node:path');
const sharp = require('sharp');

const root = path.resolve(__dirname, '..');
const width = 960;
const height = 600;
const slides = [
  ['Dashboard', 'docs/readme-screenshots/dashboard.png'],
  ['Users', 'docs/readme-screenshots/users.png'],
  ['Tunnels', 'docs/readme-screenshots/tunnels.png'],
  ['Applications', 'docs/readme-screenshots/applications.png'],
  ['Create application', 'docs/readme-screenshots/create-application.png'],
  ['Create Access policy', 'docs/readme-screenshots/create-policy.png'],
  ['Firewall', 'docs/readme-screenshots/firewall.png'],
  ['Create Gateway policy', 'docs/readme-screenshots/create-firewall.png'],
  ['Reusable lists', 'docs/readme-screenshots/reusable-lists.png'],
  ['Devices', 'docs/readme-screenshots/devices.png'],
  ['R2 storage', 'docs/readme-screenshots/r2-storage.png'],
  ['R2 bucket', 'docs/readme-screenshots/r2-bucket.png'],
  ['Logs', 'docs/readme-screenshots/logs.png'],
  ['Analytics', 'docs/Analytics UI/U3-Screenshots/analytics-populated-overview-1440x900.png'],
];

function escapeXml(value) {
  return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]);
}

async function main() {
  const frames = [];
  for (const [index, [label, source]] of slides.entries()) {
    const screenshot = await sharp(path.join(root, source)).resize(width, height - 56, { fit: 'contain', background: '#101114' }).png().toBuffer();
    const caption = Buffer.from(`<svg width="${width}" height="56"><rect width="100%" height="100%" fill="#15171b"/><text x="24" y="36" fill="#f5f5f5" font-family="Arial,sans-serif" font-size="22" font-weight="bold">${escapeXml(label)}</text><text x="920" y="36" fill="#f38020" font-family="Arial,sans-serif" font-size="17" text-anchor="end">${index + 1} / ${slides.length}</text></svg>`);
    frames.push(await sharp({ create: { width, height, channels: 4, background: '#101114' } })
      .composite([{ input: screenshot, top: 56, left: 0 }, { input: caption, top: 0, left: 0 }])
      .removeAlpha().raw().toBuffer());
  }
  const output = path.join(root, 'docs', 'cloudgate-tour.gif');
  await sharp(Buffer.concat(frames), { raw: { width, height: height * frames.length, pageHeight: height, channels: 3 } })
    .gif({ delay: Array(slides.length).fill(3200), loop: 0, effort: 7, colours: 128 })
    .toFile(output);
  process.stdout.write(`${output}\n`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
