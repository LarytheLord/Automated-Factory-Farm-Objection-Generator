'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const backendDir = path.resolve(__dirname, '..');

// server.js reads and writes JSON files and sets timers, so each check runs in a
// short child process that prints JSON and exits. No network, no .env.
function runInServer(snippet) {
  const code = `
    process.env.SUPABASE_URL = '';
    process.env.SUPABASE_KEY = '';
    process.env.ENABLE_PERMIT_SYNC = 'false';
    const s = require('./server');
    const out = (async () => { ${snippet} })();
    Promise.resolve(out).then((v) => { process.stdout.write('@@' + JSON.stringify(v)); process.exit(0); },
      (e) => { process.stderr.write(String(e && e.stack || e)); process.exit(1); });
  `;
  const res = spawnSync(process.execPath, ['-e', code], { cwd: backendDir, encoding: 'utf8', timeout: 60000 });
  assert.equal(res.status, 0, res.stderr);
  const marker = res.stdout.lastIndexOf('@@');
  assert.ok(marker >= 0, 'no result marker in stdout');
  return JSON.parse(res.stdout.slice(marker + 2));
}

test('legal framework for Indonesia is Indonesian, not the India fallback', () => {
  const text = runInServer(`return s.getCountryLegalFramework('Indonesia');`);
  assert.match(text, /UU 32\/2009/);
  assert.match(text, /PP 22\/2021/);
  assert.match(text, /Permen LHK 4\/2021/);
  assert.match(text, /PP 28\/2025/);
  assert.doesNotMatch(text, /Prevention of Cruelty to Animals Act, 1960/);
  // thresholds from the verified source
  assert.match(text, /50,001/);
  assert.match(text, /11,501/);
});

test('legal framework does not state unverified claims as fact', () => {
  const text = runInServer(`return s.getCountryLegalFramework('Indonesia');`);
  // out-e: the AMDAL column is "-" for every livestock row, so we must not say livestock needs AMDAL by size
  assert.doesNotMatch(text, /AMDAL (is )?required for (all )?livestock/i);
  // PP 22/2021 comment period is 10 working days for AMDAL only
  assert.match(text, /10 working days/);
});

test('/api/legal-frameworks lists Indonesia and the totals add up', () => {
  const body = runInServer(`
    const http = require('http');
    const server = s.app.listen(0);
    await new Promise((r) => server.once('listening', r));
    const port = server.address().port;
    const body = await new Promise((resolve, reject) => {
      http.get('http://127.0.0.1:' + port + '/api/legal-frameworks', (res) => {
        let d = ''; res.on('data', (c) => d += c); res.on('end', () => resolve(JSON.parse(d)));
      }).on('error', reject);
    });
    server.close();
    return body;
  `);
  const id = body.frameworks.find((f) => f.country === 'Indonesia');
  assert.ok(id, 'Indonesia missing');
  assert.equal(id.status, 'Active');
  assert.ok(id.laws >= 4);
  const bullets = runInServer(`return s.getCountryLegalFramework('Indonesia');`)
    .split('\n')
    .filter((l) => l.trim().startsWith('- ')).length;
  assert.equal(id.laws, bullets, 'laws count must equal the bullets in the framework text');
  assert.equal(body.totalLaws, body.frameworks.reduce((n, f) => n + f.laws, 0));
});

test('detailed and support letters address a Dinas Lingkungan Hidup for Indonesia', () => {
  const letters = runInServer(`
    const d = { country: 'Indonesia', location: 'Kabupaten Purworejo, Jawa Tengah', project_title: 'PT Test Farm', activity: 'Poultry', yourName: 'A' };
    return [
      s.generateTemplatedLetter(d, 'detailed', 'general', 'objection'),
      s.generateTemplatedLetter(d, 'detailed', 'general', 'support'),
    ];
  `);
  for (const letter of letters) {
    assert.match(letter, /Dinas Lingkungan Hidup/);
    assert.doesNotMatch(letter, /State Pollution Control Board/);
  }
});

test('permit-sources.json has the Amdalnet entry, enabled, official, with a publisher', () => {
  const sources = JSON.parse(fs.readFileSync(path.join(backendDir, 'data/permit-sources.json'), 'utf8'));
  const src = sources.find((s) => s.key === 'id_amdalnet_announcements');
  assert.ok(src, 'source entry missing');
  assert.equal(src.type, 'amdalnet_announcements');
  assert.equal(src.enabled, true);
  assert.equal(src.trust_level, 'official');
  assert.equal(src.country, 'Indonesia');
  assert.equal(src.publisher, 'Kementerian Lingkungan Hidup (Amdalnet)');
  assert.equal(src.transform, 'id_amdalnet_announcements');
  assert.equal(src.max_pages, 40);
  assert.ok(src.max_age_days > 0);
  assert.ok(src.request_delay_ms >= 1000);
  assert.ok(src.timeout_ms >= 60000);
  assert.ok(new URL(src.url).hostname === 'amdalnet.kemenlh.go.id');
  assert.equal(src.max_runtime_ms, 360000);
  assert.equal(src.background_only, true);
});

test('an Indonesian permit is trusted even if the source set is empty, and via the host', () => {
  const res = runInServer(`
    const trusted = s.buildTrustedSourceSet();
    const base = { country: 'Indonesia', project_title: 'x' };
    return {
      key: trusted.has('id_amdalnet_announcements'),
      byUrl: s.isTrustedPermitRecord({ ...base, source_url: 'https://amdalnet.kemenlh.go.id/api/announcements/1' }, new Set()),
      other: s.isTrustedPermitRecord({ ...base, source_url: 'https://example.invalid/x' }, new Set()),
    };
  `);
  assert.equal(res.key, true);
  assert.equal(res.byUrl, true);
  assert.equal(res.other, false);
});

test('recipient fallbacks for Indonesia: DLH and ministry, no invented emails', () => {
  const { buildOfficialFallbacks } = require('../recipientFinder');
  const out = buildOfficialFallbacks({
    source_key: 'id_amdalnet_announcements',
    country: 'Indonesia',
    source_url: 'https://amdalnet.kemenlh.go.id/api/announcements/14661',
  });
  const ids = out.map((s) => s.id);
  assert.ok(ids.includes('indonesia-dlh'));
  assert.ok(ids.includes('indonesia-klh-amdalnet'));
  for (const s of out) {
    assert.ok(!s.email, `unexpected email on ${s.id}`);
  }
  const dlh = out.find((s) => s.id === 'indonesia-dlh');
  assert.match(dlh.label, /Dinas Lingkungan Hidup/);
});

test('Closed is not a pending status for the public preview', () => {
  const res = runInServer(`return { closed: s.isPendingPermitStatus('Closed'), pending: s.isPendingPermitStatus('Pending') };`);
  assert.equal(res.closed, false);
  assert.equal(res.pending, true);
});
