const assert = require('node:assert/strict');
const { test } = require('node:test');

test('HTTPS-only rejects an untrusted forwarded scheme and issues Secure cookies over the trusted proxy', async () => {
  process.env.DB_FILE = ':memory:';
  process.env.NODE_ENV = 'test';
  process.env.SESSION_SECRET = 'fixture-https-secret';
  process.env.WEBSITE_REQUIRE_HTTPS = '1';
  process.env.WEBSITE_TRUSTED_PROXIES = '192.0.2.1';
  const app = require('../app');
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/login`;
  const proxyRequest = () => fetch(url, { headers: { 'X-Forwarded-Proto': 'https' }, signal: AbortSignal.timeout(4000) });
  try {
    const rejected = await proxyRequest();
    assert.equal(rejected.status, 403);
    assert.equal(rejected.headers.has('Set-Cookie'), false);
    await rejected.text();

    app.set('trust proxy', 'loopback');
    const accepted = await proxyRequest();
    assert.equal(accepted.status, 200);
    assert.match(accepted.headers.get('Set-Cookie'), /; Secure(?:;|$)/i);
    await accepted.text();
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
