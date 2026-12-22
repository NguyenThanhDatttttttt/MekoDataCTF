const { test } = require('node:test');
const assert = require('node:assert/strict');

test('team slots and submit pacing isolate teams and release after completion', () => {
  const { createPacer, createSlots } = require('../helpers/traffic');
  let now = 0;
  const pace = createPacer(500, { now: () => now });
  const slots = createSlots(3);
  const team1 = slots.take([['team:1', 1]]);
  assert.ok(team1);
  assert.equal(slots.take([['team:1', 1]]), null);
  assert.ok(slots.take([['team:2', 1]]));
  assert.ok(slots.take([['team:3', 1]]));
  assert.equal(slots.take([['team:4', 1]]), null);
  team1();
  team1();
  assert.ok(slots.take([['team:1', 1]]));
  assert.equal(pace('team:1'), 0);
  assert.equal(pace('team:1'), 1);
  assert.equal(pace('team:2'), 0);
  now += 500;
  assert.equal(pace('team:1'), 0);
});

test('account windows recover and bound the number of tracked identities', () => {
  const { createWindow } = require('../helpers/traffic');
  let now = 0;
  const limit = createWindow(2, 1000, { now: () => now, maxKeys: 2 });
  assert.equal(limit.take('first'), 0);
  assert.equal(limit.take('first'), 0);
  assert.equal(limit.take('first'), 1);
  assert.equal(limit.take('second'), 0);
  assert.equal(limit.take('new'), 1);
  now = 1000;
  assert.equal(limit.take('new'), 0);
  assert.equal(limit.take('first'), 0);
});

test('multipart stages a file, counts actual bytes and cleans up after errors', async () => {
  const fs = require('node:fs/promises');
  const os = require('node:os');
  const path = require('node:path');
  const { PassThrough } = require('node:stream');
  const { parseMultipart } = require('../helpers/multipart');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'meko-upload-test-'));
  const body = Buffer.from('--boundary\r\nContent-Disposition: form-data; name="writeup"; filename="test.zip"\r\n\r\n12345678\r\n--boundary--\r\n');
  const request = () => {
    const req = new PassThrough();
    req.headers = { 'content-type': 'multipart/form-data; boundary=boundary' };
    return req;
  };
  try {
    const valid = request();
    const pending = parseMultipart(valid, { maxBytes: body.length, maxFileBytes: 8, directory });
    for (const byte of body) valid.write(Buffer.from([byte]));
    valid.end();
    const parsed = await pending;
    assert.equal(await fs.readFile(parsed.files[0].path, 'utf8'), '12345678');
    await parsed.cleanup();
    const oversized = request();
    const rejected = assert.rejects(parseMultipart(oversized, { maxBytes: body.length - 8, directory }), { status: 413 });
    oversized.end(body);
    await rejected;
    const oversizedFile = request();
    const fileRejected = assert.rejects(parseMultipart(oversizedFile, { maxFileBytes: 7, directory }), { status: 413 });
    oversizedFile.end(body);
    await fileRejected;
    assert.deepEqual(await fs.readdir(directory), []);
    const idle = request();
    await assert.rejects(parseMultipart(idle, { directory, idleMs: 20 }), { status: 408 });
    assert.deepEqual(await fs.readdir(directory), []);
  } finally {
    await fs.rmdir(directory);
  }
});

test('SSE rejects a third connection for one account and admits it after disconnect', async () => {
  process.env.DB_FILE = ':memory:';
  process.env.FORCAD_URL = 'http://127.0.0.1:1';
  const express = require('express');
  const arena = require('../services/arenaService');
  const app = express();
  app.get('/stream', (req, res) => {
    req.user = { id: 1, role: 'admin' };
    arena.subscribe(req, res);
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const views = [];
  async function connect() {
    const response = await fetch(origin + '/stream', { signal: AbortSignal.timeout(3000) });
    views.push(response);
    return response;
  }
  try {
    const first = await connect();
    assert.equal(first.status, 200);
    assert.equal((await connect()).status, 200);
    const blocked = await connect();
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get('retry-after'), '3');
    await first.body.cancel();
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal((await connect()).status, 200);
  } finally {
    await Promise.allSettled(views.map(view => view.body.cancel()));
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
