/**
 * Vercel catch-all API function.
 *
 * Every /api/* request is forwarded to the same router used by the local
 * Node server, so behaviour stays identical between `npm start` and the
 * deployed Mini App.
 */
import { handle } from "../server/index.js";

export const config = { maxDuration: 30 };

export default async function handler(req, res) {
  return handle(req, res);
}
