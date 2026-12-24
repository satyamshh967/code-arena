import test from 'node:test';
import assert from 'node:assert';
import { startStubExecutionService } from './helpers/stubExecutionService.js';

const service = await startStubExecutionService({ 'console.log(100 + 200);': '300' });
process.env.EXECUTION_SERVICE_URL = service.url; // read when the server config loads
const { enqueueExecution, getJobStatus } = await import('../server/src/queue/executionQueue.js');
const { closeRedisClient } = await import('../server/src/config/redis.js');

const waitForJob = async (jobId) => {
  for (let i = 0; i < 50; i++) {
    const status = await getJobStatus(jobId);
    if (status.status === 'completed' || status.status === 'failed') return status;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('Timed out waiting for the job to finish');
};

test('Asynchronous Queue Lifecycle', async (t) => {
  t.after(async () => {
    await service.close();
    await closeRedisClient();
  });

  await t.test('enqueues execution job and returns immediate jobId', async () => {
    const jobSubmission = await enqueueExecution({
      code: 'console.log("Async Queue Test");',
      language: 'javascript',
      roomId: 'test-room-101'
    });

    assert.ok(jobSubmission.jobId, 'Job ID must be returned immediately');
    assert.strictEqual(jobSubmission.status, 'queued', 'Initial job state must be queued');
    assert.ok(jobSubmission.queuedAt, 'Must include queuedAt timestamp');
  });

  await t.test('tracks job status transitions until completion', async () => {
    const jobSubmission = await enqueueExecution({
      code: 'console.log(100 + 200);',
      language: 'javascript'
    });

    const statusInitial = await getJobStatus(jobSubmission.jobId);
    assert.ok(statusInitial, 'Job status must be queryable');
    assert.ok(['queued', 'running', 'completed'].includes(statusInitial.status));

    const statusFinal = await waitForJob(jobSubmission.jobId);
    assert.strictEqual(statusFinal.status, 'completed');
    assert.strictEqual(statusFinal.output, '300');
  });

  await t.test('fails the job instead of running code when the execution service is down', async () => {
    await service.close();
    const { jobId } = await enqueueExecution({ code: 'console.log("must not run");', language: 'javascript' });
    const status = await waitForJob(jobId);

    assert.strictEqual(status.status, 'failed');
    assert.strictEqual(status.output, '');
    assert.match(status.error, /unavailable/);
  });
});
