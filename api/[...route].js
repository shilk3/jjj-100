// Vercel serverless entry: every /api/* request goes to the Hono app.
import { handle } from 'hono/vercel';
import app from '../lib/app.js';

export const config = { maxDuration: 30 };
const handler = handle(app);
export const GET = handler;
export const POST = handler;
export const PUT = handler;
export const DELETE = handler;
export const OPTIONS = handler;
