import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, '../../.env') });

const parseOrigins = (value) => (value || '')
  .split(',')
  .map((origin) => origin.trim().replace(/\/+$/, ''))
  .filter(Boolean);

const clientUrl = process.env.CLIENT_URL || 'http://localhost:3000';

export const config = {
  port: process.env.PORT || 3001,
  clientUrl,
  // Browser origins allowed to talk to the API and the realtime sockets.
  // CORS_ORIGINS is a comma-separated list; it defaults to CLIENT_URL.
  allowedOrigins: parseOrigins(process.env.CORS_ORIGINS || clientUrl),
  executionServiceUrl: process.env.EXECUTION_SERVICE_URL || 'http://localhost:3002',
  // Optional shared secret sent to the execution service on every request
  executionServiceToken: process.env.EXECUTION_SERVICE_TOKEN || '',
  nodeEnv: process.env.NODE_ENV || 'development',
};

const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/**
 * Whether a request's Origin header may use the API and sockets.
 * Requests without an Origin (curl, server-to-server, tests) are not
 * browser cross-site requests, so they are allowed; access control for
 * those has to come from elsewhere. Outside production any localhost
 * origin is accepted so the dev server works on any port.
 */
export const isOriginAllowed = (origin) => {
  if (!origin) return true;
  const normalized = origin.replace(/\/+$/, '');
  if (config.allowedOrigins.includes('*') || config.allowedOrigins.includes(normalized)) return true;
  return config.nodeEnv !== 'production' && LOCAL_ORIGIN.test(normalized);
};
