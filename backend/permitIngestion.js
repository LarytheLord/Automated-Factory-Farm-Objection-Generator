const fs = require('fs');
const path = require('path');
const {
  getSourceTransformer,
  transformIdAmdalnetAnnouncement,
  sanitizeAmdalnetAnnouncement,
  isAmdalnetLivestockAnnouncement,
  amdalnetStartDate,
  jakartaDateString,
} = require('./permitSourceTransforms');

function normalizeText(value, fallback = '') {
  if (value === null || value === undefined) return fallback;
  const text = String(value).trim();
  return text || fallback;
}

function slugify(value) {
  return normalizeText(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

function toTitleCase(value) {
  return normalizeText(value)
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function normalizeStatus(rawStatus) {
  const status = normalizeText(rawStatus, '').toLowerCase();
  if (!status) return 'Pending';

  if (
    status.includes('pending') ||
    status.includes('in process') ||
    status.includes('in review') ||
    status.includes('under review') ||
    status.includes('draft') ||
    status.includes('application received') ||
    status.includes('processing')
  ) {
    return 'Pending';
  }

  if (
    status.includes('approved') ||
    status.includes('issued') ||
    status.includes('granted') ||
    status.includes('active')
  ) {
    return 'Approved';
  }

  if (status.includes('rejected') || status.includes('denied') || status.includes('refused')) {
    return 'Rejected';
  }

  if (status.includes('withdrawn') || status.includes('cancelled') || status.includes('abandoned')) {
    return 'Withdrawn';
  }

  if (status.includes('suspended')) {
    return 'Suspended';
  }

  return toTitleCase(status);
}

function buildPermitKey(sourceKey, rawPermit) {
  const externalId = normalizeText(rawPermit.external_id);
  if (externalId) return `${sourceKey}:${externalId}`;

  const title = slugify(rawPermit.project_title);
  const location = slugify(rawPermit.location);
  const country = slugify(rawPermit.country);
  return `${sourceKey}:${title}:${location}:${country}`;
}

const PERMIT_DATE_FIELDS = ['published_at', 'consultation_deadline', 'decision_due_date'];

// Source-provided dates (YYYY-MM-DD). Kept separate from created_at/updated_at,
// which only record when this system saw the permit.
function pickPermitDates(rawPermit) {
  const dates = {};
  for (const field of PERMIT_DATE_FIELDS) {
    const value = normalizeText(rawPermit?.[field], '');
    if (value) dates[field] = value;
  }
  return dates;
}

function normalizePermit(rawPermit, source, nowIso) {
  const sourceKey = normalizeText(source?.key, 'unknown_source');
  const ingestKey = buildPermitKey(sourceKey, rawPermit);

  return {
    id: ingestKey,
    ingest_key: ingestKey,
    source_key: sourceKey,
    external_id: normalizeText(rawPermit.external_id, null),
    project_title: normalizeText(rawPermit.project_title, 'Untitled Permit'),
    location: normalizeText(rawPermit.location, 'Unknown Location'),
    country: normalizeText(rawPermit.country, normalizeText(source?.defaults?.country, 'Unknown Country')),
    activity: normalizeText(rawPermit.activity, 'Unknown Activity'),
    status: normalizeStatus(rawPermit.status),
    category: normalizeText(rawPermit.category, normalizeText(source?.defaults?.category, 'Unknown')),
    notes: normalizeText(rawPermit.notes, ''),
    source_url: normalizeText(rawPermit.source_url, normalizeText(source?.url, '')),
    source_name: normalizeText(source?.name, sourceKey),
    ...pickPermitDates(rawPermit),
    first_seen_at: nowIso,
    last_seen_at: nowIso,
    created_at: nowIso,
    updated_at: nowIso,
  };
}

function shouldIncludePermit(rawPermit, source) {
  // Minimum year filter (checked against published_at or consultation_deadline)
  const minYear = Number.isFinite(source?.min_year) ? source.min_year : null;
  if (minYear) {
    const dateStr = normalizeText(rawPermit?.published_at || rawPermit?.consultation_deadline, '');
    const year = dateStr ? parseInt(dateStr.slice(0, 4), 10) : null;
    if (!year || year < minYear) return false;
  }

  const keywords = Array.isArray(source?.include_keywords)
    ? source.include_keywords
        .map((keyword) => normalizeText(keyword, '').toLowerCase())
        .filter(Boolean)
    : [];

  const excludeKeywords = Array.isArray(source?.exclude_keywords)
    ? source.exclude_keywords
        .map((keyword) => normalizeText(keyword, '').toLowerCase())
        .filter(Boolean)
    : [];

  const fields = Array.isArray(source?.filter_fields) && source.filter_fields.length > 0
    ? source.filter_fields
    : ['project_title', 'activity', 'notes', 'location'];

  const haystack = fields
    .map((field) => normalizeText(rawPermit?.[field], '').toLowerCase())
    .filter(Boolean)
    .join(' ');

  // Exclude wins over include
  if (excludeKeywords.length > 0 && haystack && excludeKeywords.some((kw) => haystack.includes(kw))) return false;

  if (keywords.length === 0) return true;
  if (!haystack) return false;
  return keywords.some((keyword) => haystack.includes(keyword));
}

function nextHistoryId(history) {
  const max = history.reduce((highest, item) => {
    const value = Number(item?.id);
    return Number.isFinite(value) ? Math.max(highest, value) : highest;
  }, 0);
  return max + 1;
}

function resolveSourcePath(source, baseDir) {
  const sourcePath = normalizeText(source.path);
  if (!sourcePath) {
    throw new Error(`Source ${source.key} is missing path`);
  }
  return path.resolve(baseDir, sourcePath);
}

function resolveMappedValue(record, mapping) {
  if (!mapping) return null;
  if (Array.isArray(mapping)) {
    const parts = mapping
      .map((key) => normalizeText(record?.[key], ''))
      .filter(Boolean);
    return parts.length > 0 ? parts.join(', ') : null;
  }
  return normalizeText(record?.[mapping], null);
}

function mapRecordToPermit(record, source) {
  const fieldMap = source.field_map || {};
  const defaults = source.defaults || {};

  return {
    external_id:
      resolveMappedValue(record, fieldMap.external_id) || normalizeText(record.external_id, null),
    project_title:
      resolveMappedValue(record, fieldMap.project_title) ||
      normalizeText(record.project_title, normalizeText(defaults.project_title, null)),
    location:
      resolveMappedValue(record, fieldMap.location) ||
      normalizeText(record.location, normalizeText(defaults.location, null)),
    country:
      resolveMappedValue(record, fieldMap.country) ||
      normalizeText(record.country, normalizeText(defaults.country, null)),
    activity:
      resolveMappedValue(record, fieldMap.activity) ||
      normalizeText(record.activity, normalizeText(defaults.activity, null)),
    status:
      resolveMappedValue(record, fieldMap.status) ||
      normalizeText(record.status, normalizeText(defaults.status, null)),
    category:
      resolveMappedValue(record, fieldMap.category) ||
      normalizeText(record.category, normalizeText(defaults.category, null)),
    notes:
      resolveMappedValue(record, fieldMap.notes) ||
      normalizeText(record.notes, normalizeText(defaults.notes, null)),
    source_url:
      resolveMappedValue(record, fieldMap.source_url) ||
      normalizeText(record.source_url, normalizeText(defaults.source_url, null)),
  };
}

function mapSourceRecordToPermit(record, source) {
  const transformKey = normalizeText(source.transform, source.key);
  const transformer = getSourceTransformer(transformKey);
  if (typeof transformer === 'function') {
    return transformer(record, source);
  }
  return mapRecordToPermit(record, source);
}

function readLocalFilePermits(source, baseDir) {
  const filePath = resolveSourcePath(source, baseDir);
  const raw = fs.readFileSync(filePath, 'utf8');
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error(`Source ${source.key} must contain a JSON array`);
  }
  return parsed;
}

function getFetcher(fetchImpl) {
  const candidate = fetchImpl || globalThis.fetch;
  if (typeof candidate !== 'function') {
    throw new Error('Fetch API is not available for remote source ingestion');
  }
  return candidate;
}

function withTimeout(timeoutMs = 15000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  return {
    signal: controller.signal,
    clear: () => clearTimeout(timeout),
  };
}

async function fetchJson(url, fetchImpl, timeoutMs) {
  const fetcher = getFetcher(fetchImpl);
  const timeout = withTimeout(timeoutMs);
  try {
    const response = await fetcher(url, { signal: timeout.signal });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`);
    }
    return response.json();
  } finally {
    timeout.clear();
  }
}

function extractRecords(payload, source) {
  if (Array.isArray(payload)) return payload;

  const recordsPath = normalizeText(source.records_path, '');
  if (recordsPath) {
    const value = recordsPath.split('.').reduce((obj, key) => (obj ? obj[key] : undefined), payload);
    if (Array.isArray(value)) return value;
  }

  if (Array.isArray(payload?.records)) return payload.records;
  if (Array.isArray(payload?.items)) return payload.items;
  if (Array.isArray(payload?.results)) return payload.results;
  if (Array.isArray(payload?.features)) return payload.features;

  return [];
}

async function readArcGISPermits(source, fetchImpl) {
  const baseUrl = normalizeText(source.url);
  if (!baseUrl) {
    throw new Error(`Source ${source.key} is missing url`);
  }

  const baseQuery = {
    where: '1=1',
    outFields: '*',
    f: 'json',
    ...(source.query || {}),
  };

  const maxPages = Number.isFinite(source.max_pages) && source.max_pages > 0 ? source.max_pages : 1;
  const perPage = Number(baseQuery.resultRecordCount || 2000);
  const allFeatures = [];

  for (let page = 0; page < maxPages; page += 1) {
    const query = { ...baseQuery };
    if (page > 0) query.resultOffset = String(page * perPage);

    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null) {
        params.set(key, String(value));
      }
    }

    const joinChar = baseUrl.includes('?') ? '&' : '?';
    const url = `${baseUrl}${joinChar}${params.toString()}`;
    const payload = await fetchJson(url, fetchImpl, source.timeout_ms || 15000);
    const features = extractRecords(payload, source);
    allFeatures.push(...features);

    // Stop early if the server returned fewer than a full page
    if (features.length < perPage) break;
  }

  return allFeatures.map((feature) => {
    const record = feature?.attributes || feature?.properties || feature;
    return mapSourceRecordToPermit(record, source);
  });
}

async function readJsonUrlPermits(source, fetchImpl) {
  const url = normalizeText(source.url);
  if (!url) {
    throw new Error(`Source ${source.key} is missing url`);
  }

  const payload = await fetchJson(url, fetchImpl, source.timeout_ms || 15000);
  const records = extractRecords(payload, source);

  return records.map((record) => mapSourceRecordToPermit(record, source));
}

function parseCsvLine(line) {
  const fields = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

async function readCsvUrlPermits(source, fetchImpl) {
  const url = normalizeText(source.url);
  if (!url) {
    throw new Error(`Source ${source.key} is missing url`);
  }

  const fetcher = getFetcher(fetchImpl);
  const timeout = withTimeout(source.timeout_ms || 15000);
  let rawCsv;
  try {
    const response = await fetcher(url, { signal: timeout.signal });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`);
    }
    rawCsv = await response.text();
  } finally {
    timeout.clear();
  }

  const lines = rawCsv.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];

  const headers = parseCsvLine(lines[0]);
  const records = [];

  for (let i = 1; i < lines.length; i++) {
    const values = parseCsvLine(lines[i]);
    const record = {};
    for (let j = 0; j < headers.length; j++) {
      record[headers[j]] = values[j] || '';
    }
    records.push(mapSourceRecordToPermit(record, source));
  }

  return records;
}

// ─── Indonesia Amdalnet announcements (paginated JSON, public, read-only) ───

const AMDALNET_DEFAULT_URL = 'https://amdalnet.kemenlh.go.id/api/announcements';

function sleep(ms) {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

async function fetchJsonWithStatus(url, fetchImpl, timeoutMs) {
  const fetcher = getFetcher(fetchImpl);
  const timeout = withTimeout(timeoutMs);
  try {
    const response = await fetcher(url, { signal: timeout.signal, headers: { Accept: 'application/json' } });
    if (!response.ok) {
      const error = new Error(`HTTP ${response.status} ${response.statusText}`);
      error.status = response.status;
      throw error;
    }
    return await response.json();
  } finally {
    timeout.clear();
  }
}

// Sequential, polite client: at least delayMs between requests, retries on network errors,
// timeouts and HTTP 5xx or 429. Other 4xx answers are final.
function createAmdalnetClient({ fetchImpl, timeoutMs, delayMs, retries }) {
  let requested = false;
  return async function getJson(url) {
    let lastError;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      if (requested) await sleep(delayMs * (attempt + 1));
      requested = true;
      try {
        return await fetchJsonWithStatus(url, fetchImpl, timeoutMs);
      } catch (error) {
        lastError = error;
        const status = Number(error?.status);
        if (status >= 400 && status < 500 && status !== 429) break;
      }
    }
    throw lastError;
  };
}

async function readAmdalnetPermits(source, fetchImpl, options = {}) {
  const baseUrl = normalizeText(source.url, AMDALNET_DEFAULT_URL).replace(/\?.*$/, '');
  const origin = new URL(baseUrl).origin;
  const now = options.now instanceof Date ? options.now : new Date();
  const clock = typeof options.clock === 'function' ? options.clock : () => Date.now();
  const positive = (value, fallback) => (Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback);
  const maxPages = positive(source.max_pages, 40);
  const maxAgeDays = positive(source.max_age_days, 35);
  const maxRuntimeMs = positive(source.max_runtime_ms, 360000);
  const delayMs = Number.isFinite(source.request_delay_ms) && source.request_delay_ms >= 0 ? source.request_delay_ms : 1000;
  const retries = Number.isFinite(source.retries) && source.retries >= 0 ? Math.floor(source.retries) : 2;
  const getJson = createAmdalnetClient({ fetchImpl, timeoutMs: source.timeout_ms || 60000, delayMs, retries });
  const deadline = clock() + maxRuntimeMs;

  const cutoff = new Date(`${jakartaDateString(now)}T00:00:00Z`);
  cutoff.setUTCDate(cutoff.getUTCDate() - maxAgeDays);
  const cutoffDate = cutoff.toISOString().slice(0, 10);

  const farms = [];
  let finished = false;
  for (let page = 1; page <= maxPages; page += 1) {
    if (clock() >= deadline) {
      console.warn(`[${source.key}] stopped before page ${page}: max_runtime_ms ${maxRuntimeMs} reached; keeping ${farms.length} item(s) from earlier pages`);
      finished = true;
      break;
    }
    let payload;
    let items;
    try {
      payload = await getJson(`${baseUrl}?page=${page}`);
      if (!Array.isArray(payload?.data)) {
        throw new Error(`Amdalnet page ${page} has no data array`);
      }
      items = payload.data.map(sanitizeAmdalnetAnnouncement);
    } catch (error) {
      if (page === 1) throw error;
      console.warn(`[${source.key}] page ${page} failed (${error.message}); keeping ${farms.length} item(s) from pages 1-${page - 1}`);
      finished = true;
      break;
    }
    if (items.length === 0) {
      finished = true;
      break;
    }

    // Newest first: once the newest item on a page is too old, everything after it is too.
    const newest = items.map(amdalnetStartDate).filter(Boolean).sort().pop();
    if (newest && newest < cutoffDate) {
      finished = true;
      break;
    }

    farms.push(...items.filter(isAmdalnetLivestockAnnouncement));

    const lastPage = Number(payload?.last_page);
    if (Number.isFinite(lastPage) && page >= lastPage) {
      finished = true;
      break;
    }
  }
  if (!finished) {
    console.warn(`[${source.key}] max_pages ${maxPages} reached before the ${maxAgeDays} day age cutoff; older announcements were not read`);
  }

  // Resolve names once per run. A failed lookup leaves the id in the location text.
  const context = { now, provinces: new Map(), districts: new Map() };
  if (farms.length > 0) {
    try {
      const provinces = await getJson(`${origin}/api/provinces`);
      for (const row of Array.isArray(provinces?.data) ? provinces.data : []) {
        if (row?.id !== undefined && row?.name) context.provinces.set(String(row.id), String(row.name));
      }
    } catch (_error) {
      // keep ids
    }
    const districtIds = [...new Set(farms.map((item) => normalizeText(item.project?.auth_district, '')).filter(Boolean))];
    for (const districtId of districtIds) {
      try {
        const district = await getJson(`${origin}/api/districts/${encodeURIComponent(districtId)}`);
        if (district?.name) context.districts.set(districtId, String(district.name));
      } catch (_error) {
        // keep id
      }
    }
  }

  return farms.map((item) => transformIdAmdalnetAnnouncement(item, source, context));
}

async function readSourcePermits(source, baseDir, fetchImpl, options = {}) {
  const type = normalizeText(source.type, 'local_file');

  if (type === 'local_file') {
    return readLocalFilePermits(source, baseDir);
  }
  if (type === 'arcgis_mapserver') {
    return readArcGISPermits(source, fetchImpl);
  }
  if (type === 'json_url') {
    return readJsonUrlPermits(source, fetchImpl);
  }
  if (type === 'csv_url') {
    return readCsvUrlPermits(source, fetchImpl);
  }
  if (type === 'amdalnet_announcements') {
    return readAmdalnetPermits(source, fetchImpl, options);
  }

  throw new Error(`Unsupported source type: ${type}`);
}

function summarizeStatuses(permits) {
  return permits.reduce((acc, permit) => {
    const key = String(permit.status || 'Unknown');
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, {});
}

async function previewPermitSource({
  source,
  baseDir = __dirname,
  fetchImpl,
  sampleLimit = 5,
  now = new Date(),
}) {
  if (!source || !source.key) {
    throw new Error('Source is required for preview');
  }

  const nowIso = now.toISOString();
  const rawPermits = await readSourcePermits(source, baseDir, fetchImpl, { now });
  const normalized = [];
  const errorMessages = [];

  for (const rawPermit of rawPermits) {
    try {
      normalized.push(normalizePermit(rawPermit, source, nowIso));
    } catch (error) {
      if (errorMessages.length < 20) {
        errorMessages.push(error.message);
      }
    }
  }

  const limit = Math.min(Math.max(Number(sampleLimit) || 5, 1), 20);
  return {
    sourceKey: source.key,
    sourceName: source.name || source.key,
    fetched: rawPermits.length,
    normalized: normalized.length,
    errors: rawPermits.length - normalized.length,
    errorMessages,
    statusBreakdown: summarizeStatuses(normalized),
    samples: normalized.slice(0, limit),
  };
}

async function syncPermitSource({ source, ingestedPermits, statusHistory, now, baseDir, runId, fetchImpl }) {
  const nowIso = now.toISOString();
  const stats = {
    sourceKey: source.key,
    sourceName: source.name || source.key,
    fetched: 0,
    inserted: 0,
    updated: 0,
    statusChanged: 0,
    skipped: 0,
    errors: 0,
    errorMessages: [],
  };

  const existingByKey = new Map(ingestedPermits.map((permit) => [permit.ingest_key || permit.id, permit]));
  const seenKeys = new Set();

  const rawPermits = await readSourcePermits(source, baseDir, fetchImpl, { now });
  stats.fetched = rawPermits.length;

  for (const rawPermit of rawPermits) {
    try {
      if (!shouldIncludePermit(rawPermit, source)) {
        stats.skipped += 1;
        continue;
      }

      const normalized = normalizePermit(rawPermit, source, nowIso);
      if (!normalized.project_title || !normalized.country || !normalized.location) {
        stats.skipped += 1;
        continue;
      }

      if (seenKeys.has(normalized.ingest_key)) {
        stats.skipped += 1;
        continue;
      }
      seenKeys.add(normalized.ingest_key);

      const existing = existingByKey.get(normalized.ingest_key);
      if (!existing) {
        ingestedPermits.push(normalized);
        existingByKey.set(normalized.ingest_key, normalized);
        stats.inserted += 1;
        continue;
      }

      const previousStatus = normalizeText(existing.status, 'Pending');
      const nextStatus = normalizeText(normalized.status, 'Pending');

      existing.project_title = normalized.project_title;
      existing.location = normalized.location;
      existing.country = normalized.country;
      existing.activity = normalized.activity;
      existing.status = nextStatus;
      existing.category = normalized.category;
      existing.notes = normalized.notes;
      existing.source_url = normalized.source_url;
      existing.source_name = normalized.source_name;
      existing.external_id = normalized.external_id;
      for (const field of PERMIT_DATE_FIELDS) {
        if (normalized[field]) existing[field] = normalized[field];
      }
      existing.last_seen_at = nowIso;
      existing.updated_at = nowIso;

      stats.updated += 1;

      if (previousStatus !== nextStatus) {
        statusHistory.push({
          id: nextHistoryId(statusHistory),
          permit_key: existing.ingest_key,
          source_key: source.key,
          previous_status: previousStatus,
          new_status: nextStatus,
          changed_at: nowIso,
          run_id: runId,
        });
        stats.statusChanged += 1;
      }
    } catch (error) {
      stats.errors += 1;
      stats.errorMessages.push(error.message);
    }
  }

  return stats;
}

async function syncPermitSources({
  sources,
  sourceKey,
  ingestedPermits,
  statusHistory,
  ingestionRuns,
  now = new Date(),
  baseDir = __dirname,
  fetchImpl,
  skipBackgroundOnly = false,
}) {
  // Sources marked background_only take minutes to read. Request handlers pass
  // skipBackgroundOnly so they only run such a source when it is asked for by key.
  const skippedBackgroundOnly = [];
  const selected = (Array.isArray(sources) ? sources : []).filter((source) => {
    if (sourceKey) return source.key === sourceKey;
    if (source.enabled === false) return false;
    if (skipBackgroundOnly && source.background_only === true) {
      skippedBackgroundOnly.push(source.key);
      return false;
    }
    return true;
  });

  if (selected.length === 0) {
    throw new Error(sourceKey ? `Source not found or disabled: ${sourceKey}` : 'No enabled permit sources configured');
  }

  const runId = `run-${now.getTime()}-${Math.random().toString(36).slice(2, 8)}`;
  const run = {
    id: runId,
    started_at: now.toISOString(),
    completed_at: null,
    source_keys: selected.map((source) => source.key),
    skipped_background_only: skippedBackgroundOnly,
    inserted: 0,
    updated: 0,
    status_changed: 0,
    skipped: 0,
    errors: 0,
    source_results: [],
  };

  for (const source of selected) {
    try {
      const sourceStats = await syncPermitSource({
        source,
        ingestedPermits,
        statusHistory,
        now,
        baseDir,
        runId,
        fetchImpl,
      });
      run.inserted += sourceStats.inserted;
      run.updated += sourceStats.updated;
      run.status_changed += sourceStats.statusChanged;
      run.skipped += sourceStats.skipped;
      run.errors += sourceStats.errors;
      run.source_results.push(sourceStats);
    } catch (error) {
      run.errors += 1;
      run.source_results.push({
        sourceKey: source.key,
        sourceName: source.name || source.key,
        fetched: 0,
        inserted: 0,
        updated: 0,
        statusChanged: 0,
        skipped: 0,
        errors: 1,
        errorMessages: [error.message],
      });
    }
  }

  run.completed_at = new Date().toISOString();
  ingestionRuns.push(run);

  return { run };
}

module.exports = {
  buildPermitKey,
  normalizePermit,
  normalizeStatus,
  mapRecordToPermit,
  mapSourceRecordToPermit,
  readSourcePermits,
  previewPermitSource,
  shouldIncludePermit,
  syncPermitSource,
  syncPermitSources,
};
