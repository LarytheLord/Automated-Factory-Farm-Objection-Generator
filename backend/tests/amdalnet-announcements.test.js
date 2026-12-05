'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  readSourcePermits,
  shouldIncludePermit,
  syncPermitSource,
  syncPermitSources,
  normalizePermit,
  normalizeStatus,
} = require('../permitIngestion');
const {
  getSourceTransformer,
  transformIdAmdalnetAnnouncement,
} = require('../permitSourceTransforms');

// Sentinel values that must never appear in any output.
const PII = {
  picName: 'PII_PIC_NAME_ZXQ',
  picAddress: 'PII_PIC_ADDRESS_ZXQ',
  csName: 'PII_CS_NAME_ZXQ',
  csAddress: 'PII_CS_ADDRESS_ZXQ',
  initiatorName: 'PII_INITIATOR_NAME_ZXQ',
  initiatorEmail: 'pii_initiator_zxq@example.invalid',
  phone: '+62-PII-ZXQ-0000',
  locationDesc: 'PII_LOCATION_DESC_ZXQ',
};
const PII_KEYS = ['pic_name', 'pic_address', 'cs_name', 'cs_address', 'initiator', 'phone', 'email', 'location_desc'];

function announcement({ id, title, kbli, start, end, scale = '200000.00', unit = '(PS)', province = '13', district = '193' }) {
  return {
    id,
    project_id: 4000000 + id,
    pic_name: PII.picName,
    pic_address: PII.picAddress,
    cs_name: PII.csName,
    cs_address: PII.csAddress,
    project_result: 'UKL-UPL',
    project_type: 'x',
    project_location: 'x',
    potential_impact: 'Konstruksi, Operasi',
    start_date: `${start} 00:00:00`,
    end_date: `${end} 00:00:00`,
    created_at: `${start}T03:00:00.000000Z`,
    initiator: { name: PII.initiatorName, email: PII.initiatorEmail },
    project: {
      id: 1000 + id,
      project_title: title,
      kbli,
      sector: '3845',
      authority: 'Kabupaten',
      auth_province: province,
      auth_district: district,
      scale,
      scale_unit: unit,
      risk_level: 'MT',
      kawasan_lindung: 'N',
      registration_no: `reg-${id}`,
      required_doc: 'UKL-UPL',
      location_desc: `<p>${PII.locationDesc}</p>`,
      phone: PII.phone,
      email: PII.initiatorEmail,
    },
  };
}

function fixtureItems() {
  return [
    announcement({
      id: 14661,
      title: 'PT. Charoen Pokphand Jaya Farm',
      kbli: '01468',
      start: '2026-11-26',
      end: '2026-12-10',
    }),
    announcement({
      id: 14660,
      title: 'PT AYAM LEZAT - pengolahan daging ayam (nugget)',
      kbli: '10101',
      start: '2026-11-26',
      end: '2026-12-10',
      scale: '5',
      unit: 'ton/hari',
    }),
    announcement({
      id: 14659,
      title: 'ZAFIRAH STORE',
      kbli: '47711',
      start: '2026-11-26',
      end: '2026-12-10',
      scale: '5.00',
      unit: 'liter/detik',
      province: '12',
      district: '185',
    }),
  ];
}

// A fake fetch that records every call. pages: array of arrays of items.
function makeFetch({ pages, failFirst = 0, districts, provinces, failPages = [], rawPages = {} } = {}) {
  const calls = [];
  let failures = 0;
  const districtTable = districts || {
    193: { id: 193, id_prov: 13, name: 'KABUPATEN PURWOREJO', latitude: '-7.7', longitude: '110.0' },
    185: { id: 185, id_prov: 12, name: 'KOTA BANDUNG', latitude: '-6.9', longitude: '107.6' },
  };
  const provinceTable = provinces || [
    { id: 13, name: 'JAWA TENGAH' },
    { id: 12, name: 'JAWA BARAT' },
  ];
  const respond = (body, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'ERR',
    json: async () => body,
  });
  const fetchImpl = async (url) => {
    calls.push(String(url));
    const u = new URL(String(url));
    if (u.pathname === '/api/announcements') {
      if (failures < failFirst) {
        failures += 1;
        return respond({}, 500);
      }
      const page = Number(u.searchParams.get('page') || '1');
      if (failPages.includes(page)) return respond({}, 500);
      if (rawPages[page] !== undefined) return respond(rawPages[page]);
      const data = pages[page - 1] || [];
      return respond({ current_page: page, last_page: pages.length, total: pages.length * 10, data });
    }
    if (u.pathname === '/api/provinces') return respond({ data: provinceTable });
    const m = u.pathname.match(/^\/api\/districts\/(\d+)$/);
    if (m) {
      const row = districtTable[m[1]];
      return row ? respond(row) : respond({}, 404);
    }
    return respond({}, 404);
  };
  return { fetchImpl, calls };
}

const source = {
  key: 'id_amdalnet_announcements',
  name: 'Amdalnet announcements',
  type: 'amdalnet_announcements',
  url: 'https://amdalnet.kemenlh.go.id/api/announcements',
  country: 'Indonesia',
  max_pages: 40,
  max_age_days: 35,
  request_delay_ms: 0,
  retries: 2,
  timeout_ms: 5000,
};

const NOW = new Date('2026-12-05T05:00:00Z');
const opts = { now: NOW };

test('only the livestock farm survives and fields are mapped', async () => {
  const { fetchImpl } = makeFetch({ pages: [fixtureItems()] });
  const permits = await readSourcePermits(source, __dirname, fetchImpl, opts);
  assert.equal(permits.length, 1);
  const p = permits[0];
  assert.equal(p.external_id, '14661');
  assert.equal(p.project_title, 'PT. Charoen Pokphand Jaya Farm');
  assert.equal(p.country, 'Indonesia');
  assert.equal(p.location, 'Kabupaten Purworejo, Jawa Tengah');
  assert.match(p.activity, /poultry/i);
  assert.match(p.activity, /breeding/i);
  assert.equal(p.published_at, '2026-11-26');
  assert.equal(p.consultation_deadline, '2026-12-10');
  assert.equal(p.status, 'Pending');
  assert.equal(p.source_url, 'https://amdalnet.kemenlh.go.id/api/announcements/14661');
  assert.match(p.notes, /Source URL: https:\/\/amdalnet\.kemenlh\.go\.id\/api\/announcements\/14661/);
  assert.match(p.notes, /Document type: UKL-UPL/);
  assert.match(p.notes, /KBLI: 01468/);
  assert.match(p.notes, /Registration no: reg-14661/);
  assert.match(p.notes, /Amdalnet announcement window: 2026-11-26 to 2026-12-10/);
  assert.doesNotMatch(p.notes, /Comment window/);
  assert.match(p.notes, /Protected area \(kawasan lindung\): N/);
  assert.match(p.notes, /200000(\.00)? \(PS\)/);
});

test('no personal field name or value appears anywhere in the output', async () => {
  const { fetchImpl } = makeFetch({ pages: [fixtureItems()] });
  const permits = await readSourcePermits(source, __dirname, fetchImpl, opts);
  const blob = JSON.stringify(permits);
  for (const value of Object.values(PII)) {
    assert.ok(!blob.includes(value), `leaked value ${value}`);
  }
  for (const key of PII_KEYS) {
    assert.ok(!blob.includes(`"${key}"`), `leaked key ${key}`);
  }
  assert.ok(!/PII_|zxq/i.test(blob));
});

test('no personal data after a full sync into the permit store', async () => {
  const { fetchImpl } = makeFetch({ pages: [fixtureItems()] });
  const ingested = [];
  const history = [];
  const stats = await syncPermitSource({
    source: { ...source, enabled: true },
    ingestedPermits: ingested,
    statusHistory: history,
    now: NOW,
    baseDir: __dirname,
    runId: 'test-run',
    fetchImpl,
  });
  assert.equal(stats.inserted, 1);
  assert.equal(stats.errors, 0);
  assert.equal(ingested.length, 1);
  assert.equal(ingested[0].ingest_key, 'id_amdalnet_announcements:14661');
  assert.equal(ingested[0].country, 'Indonesia');
  assert.ok(!/PII_|zxq/i.test(JSON.stringify(ingested)));
});

test('status is Pending while the window is open and Closed after it ends (Asia/Jakarta date)', () => {
  const record = fixtureItems()[0];
  const open = transformIdAmdalnetAnnouncement(record, source, { now: new Date('2026-12-10T10:00:00Z') });
  assert.equal(open.status, 'Pending'); // 17:00 on 10 Dec in Jakarta, window still open
  // 2026-12-10T18:00Z is already 11 Dec 01:00 in Jakarta: closed.
  const closed = transformIdAmdalnetAnnouncement(record, source, { now: new Date('2026-12-10T18:00:00Z') });
  assert.equal(closed.status, 'Closed');
  const later = transformIdAmdalnetAnnouncement(record, source, { now: new Date('2026-12-20T00:00:00Z') });
  assert.equal(later.status, 'Closed');
});

test('a closed window is stored as Closed, not remapped to Pending, through normalizePermit', () => {
  assert.equal(normalizeStatus('Closed'), 'Closed');
  assert.equal(normalizeStatus('Under Review'), 'Pending'); // why the transformer must not emit it
  const mapped = transformIdAmdalnetAnnouncement(fixtureItems()[0], source, { now: new Date('2026-12-20T00:00:00Z') });
  assert.equal(normalizePermit(mapped, source, '2026-12-20T00:00:00.000Z').status, 'Closed');
});

test('a closed announcement synced into the store is Closed, and an open one turns Closed on the next sync', async () => {
  const { fetchImpl } = makeFetch({ pages: [fixtureItems()] });
  const ingested = [];
  const history = [];
  const run = (now) => syncPermitSource({
    source: { ...source, enabled: true }, ingestedPermits: ingested, statusHistory: history,
    now, baseDir: __dirname, runId: 'r', fetchImpl,
  });
  await run(new Date('2026-12-05T05:00:00Z'));
  assert.equal(ingested[0].status, 'Pending');
  await run(new Date('2026-12-20T05:00:00Z')); // age cutoff is 35 days: still read
  assert.equal(ingested[0].status, 'Closed');
  assert.equal(history.length, 1);
  assert.equal(history[0].previous_status, 'Pending');
  assert.equal(history[0].new_status, 'Closed');

  const fresh = [];
  await syncPermitSource({
    source: { ...source, enabled: true }, ingestedPermits: fresh, statusHistory: [],
    now: new Date('2026-12-20T05:00:00Z'), baseDir: __dirname, runId: 'r', fetchImpl,
  });
  assert.equal(fresh[0].status, 'Closed');
});

test('the already-mapped passthrough rebuilds a whitelisted object', () => {
  const once = transformIdAmdalnetAnnouncement(fixtureItems()[0], source, { now: NOW });
  const dirty = { ...once, pic_name: PII.picName, initiator: { name: PII.initiatorName }, phone: PII.phone, extra: 'x' };
  const out = transformIdAmdalnetAnnouncement(dirty, source, { now: NOW });
  assert.deepEqual(out, once);
  assert.ok(!/PII_|zxq/i.test(JSON.stringify(out)));
  assert.ok(!('extra' in out));
});

test('created_at fallback is converted to Asia/Jakarta before taking the date', () => {
  const record = fixtureItems()[0];
  delete record.start_date;
  record.created_at = '2026-12-05T20:00:00.000000Z'; // 03:00 on 6 Dec in Jakarta
  const out = transformIdAmdalnetAnnouncement(record, source, { now: NOW });
  assert.equal(out.published_at, '2026-12-06');
  assert.match(out.notes, /Published at: 2026-12-06/);
  record.created_at = '2026-12-05T13:09:55.000000Z';
  assert.equal(transformIdAmdalnetAnnouncement(record, source, { now: NOW }).published_at, '2026-12-05');
});

test('transformer is registered and works without context (ids as location fallback)', () => {
  const fn = getSourceTransformer('id_amdalnet_announcements');
  assert.equal(typeof fn, 'function');
  const out = fn(fixtureItems()[0], source);
  assert.equal(out.country, 'Indonesia');
  assert.match(out.location, /193/);
  assert.match(out.location, /13/);
});

test('transformer is idempotent on an already mapped permit (scheduler maps twice)', () => {
  const once = transformIdAmdalnetAnnouncement(fixtureItems()[0], source, { now: NOW });
  const twice = transformIdAmdalnetAnnouncement(once, source, { now: NOW });
  assert.deepEqual(twice, once);
});

test('KBLI to activity mapping', () => {
  const t = (kbli, title = 'Usaha') =>
    transformIdAmdalnetAnnouncement(
      announcement({ id: 1, title, kbli, start: '2026-12-01', end: '2026-12-15' }),
      source,
      { now: NOW }
    ).activity;
  assert.match(t('01411'), /beef/i);
  assert.match(t('01412'), /dairy/i);
  assert.match(t('01413'), /cattle/i);
  assert.match(t('01441'), /sheep|goat/i);
  assert.match(t('01450'), /pig/i);
  assert.match(t('01461'), /broiler/i);
  assert.match(t('01462'), /layer|egg/i);
  assert.match(t('01463'), /breeding/i);
  assert.match(t('01468'), /breeding/i);
  assert.match(t('01469'), /poultry/i);
  // every livestock activity must carry a word the server's domain classifier knows
  for (const code of ['01411', '01412', '01413', '01421', '01441', '01450', '01461', '01462', '01463', '01468', '01469', '01491']) {
    assert.match(t(code), /livestock|poultry|pig|dairy|broiler|layer/i, code);
  }
});

test('livestock filter: KBLI 014x or a title match, never KBLI 10xx', async () => {
  const mk = (id, title, kbli) => announcement({ id, title, kbli, start: '2026-12-01', end: '2026-12-15' });
  const items = [
    mk(1, 'Peternakan Sapi Maju', 'non KBLI'),
    mk(2, 'CV Budidaya Babi Sejahtera', '99999'),
    mk(3, 'Kandang Ayam Ras Petelur Makmur', 'non 01462'),
    mk(4, 'Peternakan Unggas Mandiri', '99999'),
    mk(5, 'Rumah Potong Ayam dan pengolahan daging', '10101'),
    mk(6, 'Pengolahan Daging Sapi Beku', '10101'),
    mk(7, 'UD Sapi Perah Lembang', '01412'),
    mk(8, 'Toko Sapiens Mart', '47111'),
    mk(9, 'Penggilingan Padi', '10611'),
    mk(10, 'PT Unggas Pangan Olahan', '10790'),
    mk(11, 'Rumah Makan Sapi Bakar', '56101'),
    mk(12, 'Toko Daging Sapi dan Ayam', '47221'),
  ];
  const { fetchImpl } = makeFetch({ pages: [items] });
  const permits = await readSourcePermits(source, __dirname, fetchImpl, opts);
  assert.deepEqual(
    permits.map((p) => p.external_id).sort((a, b) => Number(a) - Number(b)),
    ['1', '2', '3', '4', '7']
  );
});

test('stops at last_page and at max_pages', async () => {
  const recent = (id) => announcement({ id, title: 'Peternakan Ayam Ras', kbli: '01461', start: '2026-12-01', end: '2026-12-15' });
  const pages = [[recent(1)], [recent(2)], [recent(3)], [recent(4)]];

  const a = makeFetch({ pages });
  const all = await readSourcePermits({ ...source }, __dirname, a.fetchImpl, opts);
  assert.equal(all.length, 4);
  assert.equal(a.calls.filter((c) => c.includes('/api/announcements?')).length, 4);

  const b = makeFetch({ pages });
  const two = await readSourcePermits({ ...source, max_pages: 2 }, __dirname, b.fetchImpl, opts);
  assert.equal(two.length, 2);
  assert.equal(b.calls.filter((c) => c.includes('/api/announcements?')).length, 2);
});

test('stops early when the newest start_date on a page is older than max_age_days', async () => {
  const mk = (id, start) => announcement({ id, title: 'Peternakan Ayam Ras', kbli: '01461', start, end: '2026-12-15' });
  const pages = [
    [mk(1, '2026-12-04')],
    [mk(2, '2026-11-20')],
    [mk(3, '2026-10-01')], // 65 days old: newest on this page is older than 35 days -> stop here
    [mk(4, '2026-09-29')], // must never be requested
  ];
  const f = makeFetch({ pages });
  const permits = await readSourcePermits({ ...source, max_age_days: 35 }, __dirname, f.fetchImpl, opts);
  assert.deepEqual(permits.map((p) => p.external_id), ['1', '2']);
  const pageCalls = f.calls.filter((c) => c.includes('/api/announcements?'));
  assert.equal(pageCalls.length, 3);
  assert.ok(!pageCalls.some((c) => c.includes('page=4')));
});

test('retries a failed request twice, then gives up with an error', async () => {
  const ok = makeFetch({ pages: [fixtureItems()], failFirst: 2 });
  const permits = await readSourcePermits(source, __dirname, ok.fetchImpl, opts);
  assert.equal(permits.length, 1);
  assert.equal(ok.calls.filter((c) => c.includes('/api/announcements?')).length, 3);

  const bad = makeFetch({ pages: [fixtureItems()], failFirst: 99 });
  await assert.rejects(() => readSourcePermits(source, __dirname, bad.fetchImpl, opts), /HTTP 500/);
  assert.equal(bad.calls.filter((c) => c.includes('/api/announcements?')).length, 3);
});

test('each district id is fetched once per run and provinces once', async () => {
  const mk = (id) => announcement({ id, title: 'Peternakan Ayam Ras', kbli: '01461', start: '2026-12-01', end: '2026-12-15' });
  const f = makeFetch({ pages: [[mk(1), mk(2), mk(3)]] });
  const permits = await readSourcePermits(source, __dirname, f.fetchImpl, opts);
  assert.equal(permits.length, 3);
  assert.equal(f.calls.filter((c) => c.includes('/api/districts/193')).length, 1);
  assert.equal(f.calls.filter((c) => c.includes('/api/provinces')).length, 1);
});

test('a failed district lookup falls back to ids instead of failing the run', async () => {
  const f = makeFetch({ pages: [fixtureItems()], districts: {} });
  const permits = await readSourcePermits(source, __dirname, f.fetchImpl, opts);
  assert.equal(permits.length, 1);
  assert.match(permits[0].location, /193/);
});

test('shouldIncludePermit keeps the mapped farm (min_year style filters do not drop it)', async () => {
  const { fetchImpl } = makeFetch({ pages: [fixtureItems()] });
  const [p] = await readSourcePermits(source, __dirname, fetchImpl, opts);
  assert.equal(shouldIncludePermit(p, { ...source, min_year: 2026 }), true);
});

test('the transformer alone drops personal data from a raw, unsanitized announcement', () => {
  const out = transformIdAmdalnetAnnouncement(fixtureItems()[0], source, { now: NOW });
  const blob = JSON.stringify(out);
  assert.ok(!/PII_|zxq/i.test(blob));
  for (const key of PII_KEYS) assert.ok(!blob.includes(`"${key}"`), key);
});

const farm = (id, start = '2026-12-01') => announcement({ id, title: 'Peternakan Ayam Ras', kbli: '01461', start, end: '2026-12-15' });

test('a failing later page keeps the items already fetched and warns with the page number', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const f = makeFetch({ pages: [[farm(1)], [farm(2)], [farm(3)]], failPages: [2] });
  const permits = await readSourcePermits(source, __dirname, f.fetchImpl, opts);
  assert.deepEqual(permits.map((p) => p.external_id), ['1']);
  assert.ok(warn.mock.calls.some((c) => /page 2/.test(String(c.arguments[0]))));
  assert.equal(f.calls.filter((c) => c.includes('page=3')).length, 0);
});

test('a failing first page still throws (nothing was fetched)', async () => {
  const f = makeFetch({ pages: [[farm(1)]], failPages: [1] });
  await assert.rejects(() => readSourcePermits(source, __dirname, f.fetchImpl, opts), /HTTP 500/);
});

test('a payload without a data array is an error for that page, not silent success', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const bad1 = makeFetch({ pages: [[farm(1)]], rawPages: { 1: { current_page: 1, last_page: 5, message: 'oops' } } });
  await assert.rejects(() => readSourcePermits(source, __dirname, bad1.fetchImpl, opts), /no data array/);

  const bad2 = makeFetch({ pages: [[farm(1)], [farm(2)]], rawPages: { 2: { data: 'nope', last_page: 2 } } });
  const permits = await readSourcePermits(source, __dirname, bad2.fetchImpl, opts);
  assert.deepEqual(permits.map((p) => p.external_id), ['1']);
  assert.ok(warn.mock.calls.some((c) => /page 2/.test(String(c.arguments[0])) && /no data array/.test(String(c.arguments[0]))));
});

test('max_runtime_ms stops the read and keeps what was fetched', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  let tick = 0;
  const clock = () => (tick += 100000); // every check advances 100 s
  const f = makeFetch({ pages: [[farm(1)], [farm(2)], [farm(3)], [farm(4)]] });
  const permits = await readSourcePermits({ ...source, max_runtime_ms: 250000 }, __dirname, f.fetchImpl, { now: NOW, clock });
  // clock: deadline = 100000 + 250000 = 350000; checks at 200000 (page 1), 300000 (page 2), 400000 (stop before page 3)
  assert.deepEqual(permits.map((p) => p.external_id), ['1', '2']);
  assert.ok(warn.mock.calls.some((c) => /max_runtime_ms/.test(String(c.arguments[0])) && /page 3/.test(String(c.arguments[0]))));
  assert.equal(f.calls.filter((c) => c.includes('/api/announcements?')).length, 2);
});

test('max_pages truncating before the age cutoff is logged', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const f = makeFetch({ pages: [[farm(1)], [farm(2)], [farm(3)], [farm(4)]] });
  await readSourcePermits({ ...source, max_pages: 2 }, __dirname, f.fetchImpl, opts);
  assert.ok(warn.mock.calls.some((c) => /max_pages 2 reached/.test(String(c.arguments[0]))));
  warn.mock.resetCalls();
  await readSourcePermits({ ...source, max_pages: 4 }, __dirname, makeFetch({ pages: [[farm(1)], [farm(2)]] }).fetchImpl, opts);
  assert.equal(warn.mock.calls.length, 0, 'no warning when the read ended at last_page');
});

test('syncPermitSources skips background_only sources unless asked by key', async () => {
  const bg = { ...source, enabled: true, background_only: true };
  const other = { key: 'other_json', name: 'Other', type: 'json_url', url: 'https://example.invalid/x.json', enabled: true };
  const fetchImpl = async (url) => {
    if (String(url).includes('example.invalid')) return { ok: true, status: 200, json: async () => [] };
    return makeFetch({ pages: [fixtureItems()] }).fetchImpl(url);
  };
  const args = () => ({ ingestedPermits: [], statusHistory: [], ingestionRuns: [], now: NOW, baseDir: __dirname, fetchImpl });

  const inline = await syncPermitSources({ ...args(), sources: [bg, other], skipBackgroundOnly: true });
  assert.deepEqual(inline.run.source_keys, ['other_json']);
  assert.deepEqual(inline.run.skipped_background_only, ['id_amdalnet_announcements']);

  const byKey = await syncPermitSources({ ...args(), sources: [bg, other], sourceKey: bg.key, skipBackgroundOnly: true });
  assert.deepEqual(byKey.run.source_keys, ['id_amdalnet_announcements']);
  assert.equal(byKey.run.inserted, 1);

  const background = await syncPermitSources({ ...args(), sources: [bg, other] });
  assert.deepEqual(background.run.source_keys, ['id_amdalnet_announcements', 'other_json']);
});
