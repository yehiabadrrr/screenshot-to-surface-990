// The owner's own export (privacy rule 8). Only for a signed-in user, and only their company.
import { exportAll } from '../../../data/export';
import { currentSession } from '../../../lib/session';

export async function GET(): Promise<Response> {
  const session = await currentSession();
  if (!session) return new Response(null, { status: 401 });
  return Response.json(await exportAll(session.companyId), { headers: { 'Cache-Control': 'no-store' } });
}
