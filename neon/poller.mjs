// Neon Function "poller": a Neon schedule trigger calls this every minute on
// countdown day, and it asks the app to fetch triple j's latest plays.
// Dependency-free so it deploys as a single file (no bundling).
// Env: POLL_URL (https://<app>/api/poll), POLL_SECRET (the app's ADMIN_SECRET).
export default {
  async fetch(req) {
    if (!req.headers.get('x-neon-trigger-invocation-id')) return new Response('forbidden', { status: 403 });
    const r = await fetch(process.env.POLL_URL, { method: 'POST', headers: { 'x-admin-secret': process.env.POLL_SECRET } });
    const body = await r.text();
    console.log('poll', r.status, body);
    return new Response(body, { status: r.status, headers: { 'content-type': 'application/json' } });
  },
};
