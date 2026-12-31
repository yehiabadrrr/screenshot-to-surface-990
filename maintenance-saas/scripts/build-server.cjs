// Bundles the background worker and the two commands (database setup, invitation link) into dist/.
const path = require('node:path');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');
esbuild
  .build({
    absWorkingDir: root,
    entryPoints: { worker: 'src/worker/index.ts', migrate: 'src/cli/migrate.ts', invite: 'src/cli/invite.ts' },
    outdir: 'dist',
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    outExtension: { '.js': '.js' },
    external: ['pg-native'],
    logLevel: 'info',
  })
  .catch(() => process.exit(1));
