// Vercel serverless entry. vercel.json rewrites every /api/* request here;
// the original path is kept, so Hono routes on it.
import { handle } from 'hono/vercel';
import app from '../lib/app.js';

export const config = { maxDuration: 30 };
const handler = handle(app);
export const GET = handler;
export const POST = handler;
export const PUT = handler;
export const DELETE = handler;
export const OPTIONS = handler;
