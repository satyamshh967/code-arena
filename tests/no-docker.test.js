import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Point the runner at a socket that does not exist, before it is loaded
process.env.DOCKER_SOCKET = path.join(os.tmpdir(), 'collab-no-such-docker.sock');
const { executeCode } = await import('../execution-service/src/runners/index.js');

test('user code is never run when Docker is unavailable', async (t) => {
  const marker = path.join(os.tmpdir(), `collab-escape-${process.pid}`);
  t.after(() => fs.rmSync(marker, { force: true }));

  const programs = {
    javascript: `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')`,
    python: `open(${JSON.stringify(marker)}, 'w').write('x')`,
    java: 'public class Main { public static void main(String[] a) { System.out.println("ran"); } }'
  };

  for (const [language, code] of Object.entries(programs)) {
    const result = await executeCode(language, code);
    assert.strictEqual(result.exitCode, -1, `${language} must be refused`);
    assert.strictEqual(result.output, '');
    assert.match(result.error, /Docker/);
  }
  assert.strictEqual(fs.existsSync(marker), false, 'no user code may touch the host');
});
