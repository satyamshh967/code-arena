import http from 'node:http';
import { validateCode } from '../../execution-service/src/sandbox/securityPolicy.js';

/**
 * Stands in for the execution service in server tests. It applies the real
 * security policy but never runs code: it answers from a map of known programs.
 */
export const startStubExecutionService = async (outputs) => {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const { code, language } = JSON.parse(raw);
      const check = validateCode(code, language);
      const [status, body] = check.valid
        ? [200, { output: outputs[code] ?? '', error: '', exitCode: 0, executionTime: 1 }]
        : [400, { error: `Security validation failed: ${check.reason}` }];
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    })
  };
};
