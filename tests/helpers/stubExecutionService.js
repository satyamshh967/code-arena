import http from 'node:http';

/**
 * Stands in for the execution service in server tests. It never
 * runs code: it answers from a map of known programs.
 */
export const startStubExecutionService = async (outputs) => {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const { code } = JSON.parse(raw);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ output: outputs[code] ?? '', error: '', exitCode: 0, executionTime: 1 }));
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
