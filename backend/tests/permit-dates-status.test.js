const test = require('node:test');
const assert = require('node:assert/strict');

const {
  transformIeNationalPlanningRecord,
  transformAuEpbcRecord,
} = require('../permitSourceTransforms');
const { normalizePermit, syncPermitSource } = require('../permitIngestion');
const { scorePermitForObjection } = require('../permitPriority');

// 2026-03-02 and 2026-04-27 at 00:00 UTC, as ArcGIS epoch milliseconds
const RECEIVED_MS = Date.UTC(2026, 2, 2);
const DUE_MS = Date.UTC(2026, 3, 27);

function ieRecord(overrides = {}) {
  return {
    ApplicationNumber: '26/123',
    PlanningAuthority: 'Cork County Council',
    DevelopmentDescription: 'Planning permission for a new broiler house and associated works',
    DevelopmentAddress: 'Ballyhooly, Co. Cork',
    LinkAppDetails: 'https://example.test/app/26-123',
    ReceivedDate: RECEIVED_MS,
    DecisionDueDate: DUE_MS,
    ...overrides,
  };
}

const IE_SOURCE = {
  key: 'ie_national_planning',
  name: 'Ireland National Planning Applications Register',
  transform: 'ie_national_planning',
  type: 'arcgis_mapserver',
  url: 'https://example.test/arcgis/query',
  defaults: { country: 'Ireland' },
};

test('IE transform keeps received date as published_at', () => {
  const permit = transformIeNationalPlanningRecord(ieRecord());
  assert.equal(permit.published_at, '2026-03-02');
});

test('IE transform labels DecisionDueDate as decision_due_date, not an objection deadline', () => {
  const permit = transformIeNationalPlanningRecord(ieRecord());
  assert.equal(permit.decision_due_date, '2026-04-27');
  assert.equal(permit.consultation_deadline, undefined);
});

test('normalizePermit carries the transform dates through', () => {
  const raw = transformIeNationalPlanningRecord(ieRecord());
  const nowIso = '2026-12-05T10:00:00.000Z';
  const permit = normalizePermit(raw, IE_SOURCE, nowIso);
  assert.equal(permit.published_at, '2026-03-02');
  assert.equal(permit.decision_due_date, '2026-04-27');
  // sync time fields keep meaning "when we saw it"
  assert.equal(permit.created_at, nowIso);
  assert.equal(permit.first_seen_at, nowIso);
});

test('normalizePermit carries an explicit consultation_deadline through', () => {
  const permit = normalizePermit(
    { external_id: 'X1', project_title: 'T', location: 'L', country: 'C', consultation_deadline: '2026-05-01' },
    { key: 'k' },
    '2026-12-05T10:00:00.000Z',
  );
  assert.equal(permit.consultation_deadline, '2026-05-01');
});

test('normalizePermit adds no date keys when the source has none', () => {
  const permit = normalizePermit(
    { external_id: 'X2', project_title: 'T', location: 'L', country: 'C' },
    { key: 'k' },
    '2026-12-05T10:00:00.000Z',
  );
  for (const key of ['published_at', 'consultation_deadline', 'decision_due_date']) {
    assert.equal(Object.prototype.hasOwnProperty.call(permit, key), false, `${key} should be absent`);
  }
});

test('IE transform with missing or bad dates gives no dates', () => {
  const permit = transformIeNationalPlanningRecord(ieRecord({ ReceivedDate: null, DecisionDueDate: 'abc' }));
  assert.equal(permit.published_at, null);
  assert.equal(permit.decision_due_date, null);
  const normalized = normalizePermit(permit, IE_SOURCE, '2026-12-05T10:00:00.000Z');
  assert.equal(Object.prototype.hasOwnProperty.call(normalized, 'published_at'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(normalized, 'decision_due_date'), false);
});

function fakeFetch(records) {
  return async () => ({
    ok: true,
    status: 200,
    statusText: 'OK',
    json: async () => ({ features: records.map((attributes) => ({ attributes })) }),
  });
}

test('syncPermitSource inserts a record with its dates', async () => {
  const ingested = [];
  await syncPermitSource({
    source: IE_SOURCE,
    ingestedPermits: ingested,
    statusHistory: [],
    now: new Date('2026-12-05T10:00:00.000Z'),
    runId: 'r1',
    fetchImpl: fakeFetch([ieRecord()]),
  });
  assert.equal(ingested.length, 1);
  assert.equal(ingested[0].published_at, '2026-03-02');
  assert.equal(ingested[0].decision_due_date, '2026-04-27');
});

test('syncPermitSource backfills dates on a record stored before this fix', async () => {
  const first = [];
  await syncPermitSource({
    source: IE_SOURCE,
    ingestedPermits: first,
    statusHistory: [],
    now: new Date('2026-12-05T10:00:00.000Z'),
    runId: 'r1',
    fetchImpl: fakeFetch([ieRecord()]),
  });
  const stored = { ...first[0] };
  delete stored.published_at;
  delete stored.decision_due_date;
  const store = [stored];
  const stats = await syncPermitSource({
    source: IE_SOURCE,
    ingestedPermits: store,
    statusHistory: [],
    now: new Date('2026-12-06T10:00:00.000Z'),
    runId: 'r2',
    fetchImpl: fakeFetch([ieRecord()]),
  });
  assert.equal(stats.updated, 1);
  assert.equal(store[0].published_at, '2026-03-02');
  assert.equal(store[0].decision_due_date, '2026-04-27');
});

function auStatus(description, stage) {
  return transformAuEpbcRecord({
    REFERENCE_NUMBER: '2026/1',
    NAME: 'Poultry farm',
    STATUS_DESCRIPTION: description,
    STAGE_NAME: stage || '',
  }).status;
}

test('AU status: each terminal state keeps its own meaning', () => {
  assert.equal(auStatus('Refused'), 'Rejected');
  assert.equal(auStatus('Withdrawn'), 'Withdrawn');
  assert.equal(auStatus('Lapsed'), 'Lapsed');
  assert.equal(auStatus('Completed'), 'Approved');
  assert.equal(auStatus('Post-approval'), 'Approved');
  assert.equal(auStatus('Approval decision made'), 'Approved');
});

test('AU status: open referrals stay Pending', () => {
  assert.equal(auStatus('Under assessment'), 'Pending');
  assert.equal(auStatus(''), 'Pending');
});

test('AU status survives normalizePermit unchanged', () => {
  for (const status of ['Rejected', 'Withdrawn', 'Lapsed', 'Approved', 'Pending']) {
    const permit = normalizePermit({ external_id: 'A', project_title: 'T', location: 'L', country: 'C', status }, { key: 'k' }, '2026-12-05T10:00:00.000Z');
    assert.equal(permit.status, status);
  }
});

test('priority: lapsed permits are not objection-relevant, like withdrawn and rejected', () => {
  const base = { category: 'Red', activity: 'Poultry', notes: '' };
  const pending = scorePermitForObjection({ ...base, status: 'Pending' }).score;
  for (const status of ['Lapsed', 'Withdrawn', 'Rejected']) {
    const scored = scorePermitForObjection({ ...base, status });
    assert.ok(scored.score < pending, `${status} should score below Pending`);
    assert.ok(scored.reasons.includes('permit is not actively objection-relevant'), `${status} reason`);
  }
});

// ---- review follow-ups ----

test('IE dates are the Dublin calendar date, not the UTC date (summer time)', () => {
  // 2026-07-01T00:00 Dublin (BST, UTC+1) is 2026-06-30T23:00Z
  const local = Date.parse('2026-06-30T23:00:00Z');
  const permit = transformIeNationalPlanningRecord(ieRecord({ ReceivedDate: local, DecisionDueDate: local }));
  assert.equal(permit.published_at, '2026-07-01');
  assert.equal(permit.decision_due_date, '2026-07-01');
});

test('IE dates in winter time match the UTC date', () => {
  const local = Date.parse('2026-12-01T00:00:00Z');
  const permit = transformIeNationalPlanningRecord(ieRecord({ ReceivedDate: local, DecisionDueDate: local }));
  assert.equal(permit.published_at, '2026-12-01');
});

test('IE transform returns null, not a throw, for out-of-range epochs', () => {
  for (const bad of [8.64e15 + 1, 1e20, -1e20]) {
    let permit;
    assert.doesNotThrow(() => {
      permit = transformIeNationalPlanningRecord(ieRecord({ ReceivedDate: bad, DecisionDueDate: bad }));
    });
    assert.equal(permit.published_at, null);
    assert.equal(permit.decision_due_date, null);
  }
});

test('backfill never nulls out an existing stored date', async () => {
  const stored = normalizePermit(
    transformIeNationalPlanningRecord(ieRecord()),
    IE_SOURCE,
    '2026-12-05T10:00:00.000Z',
  );
  const store = [{ ...stored }];
  // the source now returns the same application with no dates
  await syncPermitSource({
    source: IE_SOURCE,
    ingestedPermits: store,
    statusHistory: [],
    now: new Date('2026-12-06T10:00:00.000Z'),
    runId: 'r3',
    fetchImpl: fakeFetch([ieRecord({ ReceivedDate: null, DecisionDueDate: null })]),
  });
  assert.equal(store[0].published_at, '2026-03-02');
  assert.equal(store[0].decision_due_date, '2026-04-27');
});
