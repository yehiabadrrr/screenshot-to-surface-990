// The spreadsheet library is served by our own server, never from a CDN. It is the tested copy from the
// starter kit (SheetJS, Apache 2.0).
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'public', 'vendor');
fs.mkdirSync(out, { recursive: true });
for (const name of ['xlsx.full.min.js', 'xlsx-license.txt']) {
  fs.copyFileSync(path.join(root, 'starter', 'demo', name), path.join(out, name));
}
