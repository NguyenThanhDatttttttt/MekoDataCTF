const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function listen(server) {
  await new Promise(resolve => server.once('listening', resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

async function close(server) {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}

function csrf(html) {
  const token = html.match(/name="_csrf" value="([^"]+)"/)?.[1];
  assert.ok(token, 'response includes a CSRF token');
  return token;
}

test('real session and submit routes share team limits across accounts without blocking other teams', async () => {
  process.env.DB_FILE = ':memory:';
  process.env.NODE_ENV = 'test';
  process.env.SESSION_SECRET = 'local-test-session-secret';
  process.env.LOGIN_FAILURE_LIMIT = '2';
  process.env.WRITEUP_MAX_TEAM_BYTES = '10';
  process.env.WRITEUP_MAX_TOTAL_BYTES = '16';
  const uploadRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'meko-traffic-fixture-'));
  process.env.WRITEUP_STORAGE_DIR = uploadRoot;
  delete process.env.WEBSITE_TRUSTED_PROXIES;
  const forwarded = [];
  let holdTeam1;
  let firstAtJudge;
  const started = new Promise(resolve => { firstAtJudge = resolve; });
  const held = new Promise(resolve => { holdTeam1 = resolve; });
  const judge = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const flags = JSON.parse(Buffer.concat(chunks).toString());
    forwarded.push(req.headers['x-team-token']);
    if (flags[0] === 'fixture-held') {
      firstAtJudge();
      await held;
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(flags.map(flag => ({ flag, msg: 'fixture result' }))));
  }).listen(0, '127.0.0.1');
  let website;
  try {
    process.env.FORCAD_URL = await listen(judge);
    const app = require('../app');
    const User = require('../models/User');
    const Team = require('../models/Team');
    const Setting = require('../models/Setting');
    Setting.set('contest_start', '2020-01-01T08:00:00+07:00');
    const password = 'fixture-test-password';
    const users = [1, 2, 3, 4].map(n => User.create({
      email: `user${n}@example.test`, fullName: `User ${n}`, studentId: `TEST${n}`, password,
    }));
    const teams = users.slice(0, 3).map((user, index) => Team.findById(Team.createForCaptain(user, {
      name: `Team ${index + 1}`, school: '', phone: '',
    })));
    Team.join(teams[0].id, users[3], 4);

    website = app.listen(0, '127.0.0.1');
    const origin = await listen(website);
    const request = (path, options = {}) => fetch(origin + path, { signal: AbortSignal.timeout(4000), ...options });
    async function sessionFor(user) {
      const page = await request('/login');
      const cookie = page.headers.get('set-cookie').split(';')[0];
      const login = await request('/login', {
        method: 'POST', redirect: 'manual', headers: { Cookie: cookie },
        body: new URLSearchParams({ email: user.email, password, _csrf: csrf(await page.text()) }),
      });
      assert.equal(login.status, 302);
      await login.text();
      const session = login.headers.get('set-cookie').split(';')[0];
      const scoreboard = await request('/scoreboard', { headers: { Cookie: session } });
      assert.equal(scoreboard.status, 200);
      return { Cookie: session, 'X-CSRF-Token': csrf(await scoreboard.text()), 'Content-Type': 'application/json' };
    }
    const loginPage = await request('/login');
    const loginCookie = loginPage.headers.get('set-cookie').split(';')[0];
    const loginToken = csrf(await loginPage.text());
    for (const status of [401, 401, 429]) {
      const invalid = await request('/login', {
        method: 'POST', headers: { Cookie: loginCookie },
        body: new URLSearchParams({ email: 'absent@example.test', password: 'wrong', _csrf: loginToken }),
      });
      assert.equal(invalid.status, status);
      if (status === 429) assert.ok(Number(invalid.headers.get('retry-after')) > 0);
      await invalid.text();
    }

    const sessions = [];
    for (const user of users) sessions.push(await sessionFor(user));
    const submit = (headers, value) => request('/scoreboard/submit', {
      method: 'POST', headers, body: JSON.stringify({ flags: [value] }),
    });

    const oversized = await request('/scoreboard/submit', {
      method: 'POST', headers: sessions[0],
      body: JSON.stringify({ flags: Array(100).fill('A'.repeat(100)) }),
    });
    assert.equal(oversized.status, 413);
    await oversized.json();
    assert.equal(forwarded.length, 0);

    const first = submit(sessions[0], 'fixture-held');
    await Promise.race([started, first.then(() => assert.fail('first request never reached the judge'))]);
    const [teammate, otherTeam, thirdTeam] = await Promise.all([
      submit(sessions[3], 'fixture-same-team'), submit(sessions[1], 'fixture-team-2'), submit(sessions[2], 'fixture-team-3'),
    ]);
    assert.equal(teammate.status, 429);
    assert.equal(teammate.headers.get('retry-after'), '1');
    const others = await Promise.all([otherTeam.json(), thirdTeam.json()]);
    assert.deepEqual(others.map(result => result[0].flag), ['fixture-team-2', 'fixture-team-3']);
    assert.deepEqual(new Set(forwarded), new Set(teams.map(team => team.token)));
    assert.equal(forwarded.length, 3);
    holdTeam1();
    assert.equal((await (await first).json())[0].flag, 'fixture-held');
    assert.equal((await submit({ 'Content-Type': 'application/json' }, 'fixture-no-session')).status, 401);
    assert.equal(forwarded.length, 3);

    async function upload(headers) {
      const body = new FormData();
      body.set('writeup', new Blob([Buffer.from([80, 75, 3, 4, 1, 2, 3, 4])]), 'fixture.zip');
      return request('/team/writeup', {
        method: 'POST', headers: { Cookie: headers.Cookie, 'X-CSRF-Token': headers['X-CSRF-Token'] }, body,
      });
    }
    for (const [account, status] of [[0, 200], [3, 409], [1, 200], [2, 503]]) {
      const response = await upload(sessions[account]);
      assert.equal(response.status, status);
      await response.json();
    }
    assert.equal(require('../models/Writeup').stats().bytes, 16);
    assert.deepEqual(await fs.readdir(path.join(uploadRoot, '.staging')), []);
  } finally {
    holdTeam1();
    if (website) await close(website);
    await close(judge);
    await fs.rm(uploadRoot, { recursive: true, force: true });
  }
});
