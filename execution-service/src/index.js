import crypto from 'crypto';
import express from 'express';
import helmet from 'helmet';
import dotenv from 'dotenv';
import { executeCode } from './runners/index.js';
import { validateCode } from './sandbox/securityPolicy.js';
import { startExecutionWorker } from './worker/executionWorker.js';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3002;

// This service runs arbitrary code, so it is internal only: no CORS headers
// (browsers can never call it directly), and when EXECUTION_SERVICE_TOKEN is
// set every /execute call must present it. Only the main server should know it.
const SERVICE_TOKEN = process.env.EXECUTION_SERVICE_TOKEN || '';

const hasValidServiceToken = (req) => {
  if (!SERVICE_TOKEN) return true;
  const provided = Buffer.from(req.get('x-execution-token') || '');
  const expected = Buffer.from(SERVICE_TOKEN);
  return provided.length === expected.length && crypto.timingSafeEqual(provided, expected);
};

app.use(helmet());
app.use(express.json({ limit: '1mb' }));

app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok', service: 'execution-service' });
});

// Direct execution endpoint (fallback / synchronous proxy)
app.post('/execute', async (req, res) => {
  if (!hasValidServiceToken(req)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const { code, language, stdin = '' } = req.body || {};

  if (typeof code !== 'string' || !code || typeof language !== 'string' || !language) {
    return res.status(400).json({ error: 'Code and language are required' });
  }

  const securityCheck = validateCode(code, language);
  if (!securityCheck.valid) {
    return res.status(400).json({ error: `Security validation failed: ${securityCheck.reason}` });
  }

  try {
    const result = await executeCode(language, code, typeof stdin === 'string' ? stdin : '');
    res.json(result);
  } catch (error) {
    console.error('Execution error:', error);
    res.status(500).json({ error: 'Internal server error during execution' });
  }
});

// Start BullMQ asynchronous worker
startExecutionWorker();

app.listen(PORT, () => {
  console.log(`Execution service listening on port ${PORT}`);
});
