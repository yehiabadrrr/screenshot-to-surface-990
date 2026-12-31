// Creates the server's secrets on the first start and never changes them again: the two database passwords and
// the master encryption key. They live in their own Docker volumes, outside the database.
// Losing the master key makes every saved name, number and message unreadable.
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const APP_USER = 1000; // the "node" user the app runs as
const OWNER_DIR = process.argv[2] ?? '/run/owner-secrets'; // the database owner: migration and invite only
const APP_DIR = process.argv[3] ?? '/run/app-secrets'; // what the web app and the worker get

function ensure(dir, name, make) {
  const file = path.join(dir, name);
  if (fs.existsSync(file)) return;
  const temp = `${file}.new`;
  fs.writeFileSync(temp, make(), { mode: 0o400 });
  fs.chownSync(temp, APP_USER, APP_USER);
  fs.renameSync(temp, file); // all or nothing, even if the server stops half-way
  process.stdout.write(`created ${name}\n`);
}

ensure(OWNER_DIR, 'db_owner_password', () => randomBytes(24).toString('hex'));
ensure(APP_DIR, 'db_password', () => randomBytes(24).toString('hex'));
ensure(APP_DIR, 'master_key', () => randomBytes(32).toString('base64'));
