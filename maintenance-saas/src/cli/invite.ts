// `node dist/invite.js [filters|ac|pest]`: creates a company and prints its one-time sign-up link.
import { adminDatabaseUrl, appUrl, masterKey } from '../lib/config';
import { INDUSTRIES } from '../lib/industries';
import { log } from '../lib/log';
import { createCompanyWithInvite, INVITE_DAYS } from '../lib/provision';

async function main(): Promise<void> {
  const industry = process.argv[2] ?? 'filters';
  if (!INDUSTRIES[industry]) {
    process.stdout.write(`Unknown industry "${industry}". Use one of: ${Object.keys(INDUSTRIES).join(', ')}\n`);
    process.exitCode = 1;
    return;
  }
  const { token } = await createCompanyWithInvite({ adminUrl: adminDatabaseUrl(), master: masterKey(), industry });
  process.stdout.write(
    `\nNew ${industry} company created. Send this link to the owner (works once, for ${INVITE_DAYS} days):\n\n${appUrl()}/invite/${token}\n\n`,
  );
}

main().catch((error: unknown) => {
  log.error('invite.failed', error);
  process.exitCode = 1;
});
