function normalizeText(value, fallback = '') {
  if (value === null || value === undefined) return fallback;
  const text = String(value).trim();
  return text || fallback;
}

function unwrapValue(value) {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) {
    const parts = value.map((item) => unwrapValue(item)).filter(Boolean);
    return parts.join(', ');
  }
  if (typeof value === 'object') {
    if ('value' in value) return unwrapValue(value.value);
    if ('@value' in value) return unwrapValue(value['@value']);
    if ('label' in value) return unwrapValue(value.label);
    if ('name' in value) return unwrapValue(value.name);
    if ('title' in value) return unwrapValue(value.title);
    if ('notation' in value) return unwrapValue(value.notation);
    if ('@id' in value) return unwrapValue(value['@id']);

    const nested = Object.values(value)
      .map((item) => unwrapValue(item))
      .filter(Boolean);
    return nested.join(', ');
  }
  return normalizeText(value, '');
}

function pick(record, keys, fallback = '') {
  for (const key of keys) {
    const value = unwrapValue(record?.[key]);
    if (value) return value;
  }
  return fallback;
}

function pickJoined(record, keys, separator = ', ') {
  const values = keys.map((key) => unwrapValue(record?.[key])).filter(Boolean);
  return values.length > 0 ? values.join(separator) : '';
}

function transformNcDeqRecord(record) {
  const location = pickJoined(record, ['ADDRESS', 'CITY', 'STATE']) || pick(record, ['LOCATION']);
  const notes = pickJoined(record, ['COUNTY', 'APP_TYPE', 'CLASSIFICATION', 'REVIEWER'], ' | ');
  return {
    external_id: pick(record, ['APP_ID', 'APPLICATION_NUMBER', 'APP_NUM']),
    project_title: pick(record, ['NAME', 'FACILITY_NAME', 'PROJECT_NAME', 'SITE_NAME'], 'Unnamed NC Permit'),
    location,
    country: pick(record, ['COUNTRY'], 'United States'),
    activity: pick(record, ['PROG_CAT', 'PROGRAM', 'PERMIT_TYPE', 'ACTIVITY'], 'Animal Operations'),
    status: pick(record, ['STATUS', 'APP_STATUS', 'PERMIT_STATUS', 'APP_TYPE'], 'Pending'),
    category: pick(record, ['CATEGORY'], 'Unknown'),
    notes: notes || pick(record, ['FACILITY_DESC', 'COMMENTS', 'NOTES']),
    source_url: pick(record, ['SOURCE_URL', 'DETAIL_URL', 'documentURL']),
  };
}

function inferUkStatus(record) {
  const raw = [
    unwrapValue(record.status),
    unwrapValue(record.permitStatus),
    unwrapValue(record.applicationStatus),
    unwrapValue(record.type),
    unwrapValue(record.register),
    unwrapValue(record.notation),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (!raw) return 'Pending';
  if (raw.includes('application') || raw.includes('draft') || raw.includes('consultation')) return 'Pending';
  if (raw.includes('refus') || raw.includes('reject') || raw.includes('denied')) return 'Rejected';
  if (raw.includes('withdrawn') || raw.includes('revoked') || raw.includes('surrendered')) return 'Withdrawn';
  if (raw.includes('issued') || raw.includes('granted') || raw.includes('registered') || raw.includes('permit')) {
    return 'Approved';
  }
  return 'Pending';
}

function transformUkEaRecord(record) {
  const site = record?.site || {};
  const holder = record?.holder || {};
  const register = record?.register || {};

  const location = [
    unwrapValue(site.address),
    unwrapValue(site.label),
    unwrapValue(site.name),
    unwrapValue(site.localAuthority),
    unwrapValue(record.localAuthority),
  ]
    .filter(Boolean)
    .join(', ');

  const title = pick(
    {
      ...record,
      siteName: unwrapValue(site.label) || unwrapValue(site.name),
      holderName: unwrapValue(holder.label) || unwrapValue(holder.name),
      registerLabel: unwrapValue(register.label) || unwrapValue(register.name),
    },
    ['facilityName', 'operatorName', 'holderName', 'siteName', 'registerLabel'],
    'UK Industrial Installation'
  );

  return {
    external_id: pick(record, ['registrationNumber', 'permitNumber', 'permit_reference', '@id']),
    project_title: title,
    location,
    country: pick(record, ['country'], 'United Kingdom'),
    activity: pick(record, ['activityType', 'activity', 'type', 'notation'], 'Industrial Installation'),
    status: inferUkStatus(record),
    category: pick(record, ['category'], 'Unknown'),
    notes: pick(record, ['notes', 'description', 'notation']),
    source_url: pick(record, ['documentURL', '@id', 'uri', 'source_url']),
  };
}

// ─── Australia EPBC Referrals (ArcGIS) ───

const AU_NOT_PENDING_RE = /\b(completed|post-approval|lapsed|withdrawn|refused|approval decision made|referral decision made)\b/i;

function inferAuStatus(record) {
  const status = normalizeText(pick(record, ['STATUS_DESCRIPTION', 'STAGE_NAME']), '');
  if (!status) return 'Pending';
  if (!AU_NOT_PENDING_RE.test(status)) return 'Pending';
  // Keep each terminal state distinct so the UI and objection priority do not
  // treat a refused or withdrawn referral as an approval.
  if (/\brefused\b/i.test(status)) return 'Rejected';
  if (/\bwithdrawn\b/i.test(status)) return 'Withdrawn';
  if (/\blapsed\b/i.test(status)) return 'Lapsed';
  return 'Approved';
}

function transformAuEpbcRecord(record) {
  const statusDesc = normalizeText(pick(record, ['STATUS_DESCRIPTION']), '');
  const stageName = normalizeText(pick(record, ['STAGE_NAME']), '');
  const notes = [statusDesc, stageName].filter(Boolean).join(' | ');

  let sourceUrl = pick(record, ['REFERRAL_URL']);
  if (!sourceUrl || !/^https?:\/\//i.test(sourceUrl)) {
    sourceUrl = 'https://epbcnotices.environment.gov.au/referralslist/';
  }

  return {
    external_id: pick(record, ['REFERENCE_NUMBER', 'REFERRAL_NUMBER']),
    project_title: pick(record, ['NAME', 'REFERRAL_TITLE', 'PROJECT_NAME'], 'Unnamed AU Referral'),
    location: pick(record, ['PRIMARY_JURISDICTION', 'STATE'], 'Australia'),
    country: 'Australia',
    activity: pick(record, ['REFERRAL_TYPE'], 'EPBC Referral'),
    status: inferAuStatus(record),
    category: 'Unknown',
    notes,
    source_url: sourceUrl,
  };
}

// ─── Ireland EPA LEAP (JSON URL) ───

function transformIeEpaLeapRecord(record) {
  const sector = normalizeText(pick(record, ['sector']), '');
  const licenceType = normalizeText(pick(record, ['type']), '');
  const activity = [licenceType, sector].filter(Boolean).join(' - ') || 'Industrial Emissions Licence';
  const notes = [sector, licenceType].filter(Boolean).join(' | ');

  return {
    external_id: pick(record, ['authorisationnumber', 'licenceid']),
    project_title: pick(record, ['authorisationname', 'facility', 'facilityname'], 'Ireland EPA Licence'),
    location: pick(record, ['county', 'address'], 'Ireland'),
    country: 'Ireland',
    activity,
    status: pick(record, ['status'], 'Pending'),
    category: 'Unknown',
    notes,
    source_url: 'https://leap.epa.ie/',
  };
}

// ─── Ireland National Planning Applications (ArcGIS FeatureServer) ───
// Covers all 26 local authorities. The FeatureServer ignores server-side LIKE filters,
// so we fetch all NEW APPLICATION records and rely on shouldIncludePermit() + include_keywords
// in the source config to filter for intensive agriculture descriptions client-side.

function cleanIePlanningTitle(desc) {
  // Strip boilerplate planning-application prefixes so the meaningful content leads
  const stripped = desc
    .replace(/^planning permission (for development consisting of |for development |for |to )/i, '')
    .replace(/^permission (for development consisting of |for development |for |to )/i, '')
    .replace(/^consisting of\s+/i, '')
    .replace(/^proposed\s+/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  const titled = stripped.charAt(0).toUpperCase() + stripped.slice(1);
  if (titled.length <= 160) return titled;
  const cut = titled.slice(0, 157);
  const lastSpace = cut.lastIndexOf(' ');
  return (lastSpace > 60 ? cut.slice(0, lastSpace) : cut) + '...';
}

function inferIeActivity(desc) {
  const d = desc.toLowerCase();
  if (/poultry house|poultry shed|poultry farm|broiler house|broiler unit|broiler shed|laying hen|layer house|egg production|hatchery/.test(d)) {
    return 'Intensive Poultry Farm — Planning Application';
  }
  if (/pig house|pig unit|piggery|sow unit|fattening pig|pig rearing|intensive pig/.test(d)) {
    return 'Intensive Pig Farm — Planning Application';
  }
  if (/dairy farm|dairy parlour|dairy unit|milking parlour/.test(d)) {
    return 'Dairy Farm — Planning Application';
  }
  if (/slatted shed|slatted unit|slatted area|slatted floor|slatted cattle|cubicle shed|beef cattle|cattle house|cattle unit|calf rearing|livestock|weanling|bullock|heifer|store cattle/.test(d)) {
    return 'Intensive Cattle Farm — Planning Application';
  }
  if (/fish farm|aquaculture|fishery/.test(d)) {
    return 'Aquaculture — Planning Application';
  }
  if (/slurry storage|slurry tank|manure storage|manure tank/.test(d)) {
    return 'Slurry / Manure Storage — Planning Application';
  }
  return 'Intensive Agriculture — Planning Application';
}

function cleanIeLocation(addr, authority) {
  // Fix extra spaces around commas from ArcGIS data (e.g. "Town , County , Ireland")
  const cleanAddr = addr.replace(/\s+,/g, ',').replace(/,\s+/g, ', ').trim();
  const parts = [cleanAddr, authority].filter(Boolean);
  return parts.join(' — ');
}

const DUBLIN_DATE_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Dublin',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

// ArcGIS dates are epoch milliseconds for local midnight. Format the Dublin
// calendar day so summer time (UTC+1) does not shift the date back by one.
function epochMsToDublinDate(raw) {
  if (raw === null || raw === undefined || raw === '' || !Number.isFinite(Number(raw))) return null;
  const date = new Date(Number(raw));
  if (Number.isNaN(date.getTime())) return null;
  return DUBLIN_DATE_FORMAT.format(date);
}

function transformIeNationalPlanningRecord(record) {
  const appNum = normalizeText(pick(record, ['ApplicationNumber']), '');
  const authority = normalizeText(pick(record, ['PlanningAuthority']), 'Ireland');
  const desc = normalizeText(pick(record, ['DevelopmentDescription']), 'Planning Application');
  const addr = normalizeText(pick(record, ['DevelopmentAddress']), authority);
  const detailLink = normalizeText(pick(record, ['LinkAppDetails']), '');

  const publishedAt = epochMsToDublinDate(pick(record, ['ReceivedDate']));
  const deadline = epochMsToDublinDate(pick(record, ['DecisionDueDate']));

  return {
    external_id: appNum,
    project_title: cleanIePlanningTitle(desc) || 'Ireland Planning Application',
    location: cleanIeLocation(addr, authority),
    country: 'Ireland',
    activity: inferIeActivity(desc),
    status: 'Pending',
    category: 'Red',
    notes: `${authority} planning application ${appNum}. ${desc.slice(0, 400)}`,
    source_url: detailLink || 'https://www.planning.gov.ie/',
    published_at: publishedAt,
    // DecisionDueDate is the council's decision deadline, not the end of the
    // objection window, so it is not exposed as consultation_deadline.
    decision_due_date: deadline,
  };
}

// ─── Arkansas DEQ (CSV) ───

function transformArkansasDeqRecord(record) {
  const city = normalizeText(pick(record, ['FacSiteCity']), '');
  const county = normalizeText(pick(record, ['FacCountyName']), '');
  const location = [city, county, 'AR'].filter(Boolean).join(', ') || 'Arkansas';

  const statusDesc = normalizeText(pick(record, ['PmtStatusDesc']), '');
  const naicsDesc = normalizeText(pick(record, ['FacPrimaryNAICSDesc']), '');
  const notes = [statusDesc, naicsDesc].filter(Boolean).join(' | ');

  // Try to extract a date
  const rawDate = pick(record, ['PmtStatusDate', 'RecModifiedDate', 'RecCreatedDate']);

  return {
    external_id: pick(record, ['PmtNbr']),
    project_title: pick(record, ['FacName'], 'Arkansas Permit'),
    location,
    country: 'United States',
    activity: naicsDesc || 'Animal Production Permit',
    status: statusDesc || 'Pending',
    category: 'Unknown',
    notes,
    source_url: 'https://www.adeq.state.ar.us/home/pdssql/pds.aspx',
  };
}

// ─── Indonesia: Amdalnet public announcements (Kementerian Lingkungan Hidup) ───
// Source: GET https://amdalnet.kemenlh.go.id/api/announcements?page=N (public JSON, Laravel
// paginator). Each announcement opens a 14 day public comment window. The raw items also carry
// personal data (contact names, addresses, initiator). Only the fields listed in
// AMDALNET_PROJECT_FIELDS / AMDALNET_TOP_FIELDS are ever copied; everything else is dropped
// before filtering or mapping, so personal data cannot reach the permit store.

const AMDALNET_BASE_URL = 'https://amdalnet.kemenlh.go.id';
const AMDALNET_SOURCE_NAME = 'Kementerian Lingkungan Hidup (Amdalnet)';
const AMDALNET_TOP_FIELDS = ['id', 'project_id', 'project_result', 'start_date', 'end_date', 'created_at'];
const AMDALNET_PROJECT_FIELDS = [
  'project_title',
  'kbli',
  'sector',
  'authority',
  'auth_province',
  'auth_district',
  'scale',
  'scale_unit',
  'risk_level',
  'kawasan_lindung',
  'registration_no',
  'required_doc',
];

// KBLI 2020 group 014 (livestock): 0141 cattle and buffalo, 0142 horses and other equines,
// 0143 camels, 0144 sheep and goats, 0145 pigs, 0146 poultry, 0149 other livestock.
const AMDALNET_LIVESTOCK_KBLI_RE = /^014[1234569]/;
// Food manufacturing, beverages, trade and food service are never farms even when the title
// says "ayam" or "sapi" (meat processing, shops, restaurants).
const AMDALNET_NON_FARM_KBLI_RE = /^(10|11|46|47|55|56)\d{3}/;
const AMDALNET_LIVESTOCK_TEXT_RE = /\b(peternakan|ternak|ayam ras|unggas|babi|sapi)\b/i;

function sanitizeAmdalnetAnnouncement(item) {
  const source = item && typeof item === 'object' ? item : {};
  const project = source.project && typeof source.project === 'object' ? source.project : {};
  const clean = {};
  for (const key of AMDALNET_TOP_FIELDS) {
    if (source[key] !== undefined && source[key] !== null) clean[key] = source[key];
  }
  clean.project = {};
  for (const key of AMDALNET_PROJECT_FIELDS) {
    if (project[key] !== undefined && project[key] !== null) clean.project[key] = project[key];
  }
  return clean;
}

function isAmdalnetLivestockAnnouncement(item) {
  const project = item?.project || {};
  const kbli = normalizeText(project.kbli, '');
  if (AMDALNET_LIVESTOCK_KBLI_RE.test(kbli)) return true;
  if (AMDALNET_NON_FARM_KBLI_RE.test(kbli)) return false;
  const text = [project.project_title, project.sector].map((part) => normalizeText(part, '')).join(' ');
  return AMDALNET_LIVESTOCK_TEXT_RE.test(text);
}

function amdalnetDatePart(value) {
  const match = normalizeText(value, '').match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : '';
}

// Calendar date in Asia/Jakarta (UTC+7, no daylight saving), as YYYY-MM-DD.
function jakartaDateString(now = new Date()) {
  return new Date(now.getTime() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

// start_date is a plain Jakarta calendar date ('YYYY-MM-DD 00:00:00'). created_at is a UTC
// timestamp ('...T20:00:00.000000Z'), so it is converted to Jakarta before taking the date.
function amdalnetStartDate(item) {
  const start = amdalnetDatePart(item?.start_date);
  if (start) return start;
  const created = new Date(normalizeText(item?.created_at, ''));
  return Number.isNaN(created.getTime()) ? '' : jakartaDateString(created);
}

function titleCaseWords(value) {
  return normalizeText(value, '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

// Activity names come from the KBLI 2020 livestock codes. Codes confirmed against Permen LHK
// 4/2021 Lampiran I: 01411 beef cattle, 01412 dairy cattle, 01450 pigs, 01461 broiler grow-out,
// 01462 layers, 01468 layer breeding. 01463 is treated as breeding by analogy. Other codes use a
// generic group name on purpose. Every name contains a word the domain classifier recognises
// (livestock, poultry, pig, dairy).
function inferIdAmdalnetActivity(kbli, title) {
  const code = (normalizeText(kbli, '').match(/^\d{5}/) || [''])[0];
  switch (code) {
    case '01411': return 'Livestock farming - beef cattle';
    case '01412': return 'Livestock farming - dairy cattle';
    case '01450': return 'Pig farming (livestock)';
    case '01461': return 'Poultry farming - broiler grow-out';
    case '01462': return 'Poultry farming - layer hens (eggs)';
    case '01463':
    case '01468': return 'Poultry breeding farm';
    default: break;
  }
  if (/^0141/.test(code)) return 'Livestock farming - cattle';
  if (/^0144/.test(code)) return 'Livestock farming - sheep and goats';
  if (/^0146/.test(code)) return 'Poultry farming';
  if (/^0145/.test(code)) return 'Pig farming (livestock)';
  if (/^014/.test(code)) return 'Livestock farming';
  const text = normalizeText(title, '').toLowerCase();
  if (/\b(ayam|unggas)\b/.test(text)) return 'Poultry farming';
  if (/\bbabi\b/.test(text)) return 'Pig farming (livestock)';
  if (/\bsapi\b/.test(text)) return 'Livestock farming - cattle';
  return 'Livestock farming';
}

function formatAmdalnetScale(scale, unit) {
  const number = normalizeText(scale, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  return [number, normalizeText(unit, '')].filter(Boolean).join(' ');
}

// context (all optional): { now: Date, provinces: Map<id, name>, districts: Map<id, name> }
function transformIdAmdalnetAnnouncement(record, source, context = {}) {
  // The scheduler maps already mapped records a second time. Rebuild the permit from the
  // mapped keys only, so nothing else on the object can ride through.
  if (record && record.country === 'Indonesia' && record.external_id && !record.project) {
    return {
      external_id: record.external_id,
      project_title: record.project_title,
      location: record.location,
      country: 'Indonesia',
      activity: record.activity,
      status: record.status,
      category: record.category,
      notes: record.notes,
      capacity: record.capacity ?? null,
      source_url: record.source_url,
      published_at: record.published_at ?? null,
      consultation_deadline: record.consultation_deadline ?? null,
    };
  }

  const item = sanitizeAmdalnetAnnouncement(record);
  const project = item.project;
  const id = normalizeText(item.id, '');
  const title = normalizeText(project.project_title, 'Unnamed livestock project').replace(/\s+/g, ' ');
  const kbli = normalizeText(project.kbli, '');
  const docType = normalizeText(item.project_result, normalizeText(project.required_doc, 'UKL-UPL'));

  const provinceId = normalizeText(project.auth_province, '');
  const districtId = normalizeText(project.auth_district, '');
  const provinceName = (context.provinces && context.provinces.get(provinceId)) || '';
  const districtName = (context.districts && context.districts.get(districtId)) || '';
  const locationParts = [
    districtName ? titleCaseWords(districtName) : districtId ? `Amdalnet district ${districtId}` : '',
    provinceName ? titleCaseWords(provinceName) : provinceId ? `Amdalnet province ${provinceId}` : '',
  ].filter(Boolean);
  const location = locationParts.join(', ') || 'Indonesia';

  const start = amdalnetStartDate(item);
  const end = amdalnetDatePart(item.end_date);
  const today = jakartaDateString(context.now instanceof Date ? context.now : new Date());
  // start_date to end_date is the period Amdalnet shows the announcement (14 days in the data seen).
  // It is not asserted here to be a statutory comment period: PP 22/2021 gives 10 working days for
  // AMDAL, and the UKL-UPL rule was not verified. After end_date the status is 'Closed', a value
  // normalizeStatus passes through and isPendingPermitStatus does not treat as pending.
  const status = !end || end >= today ? 'Pending' : 'Closed';

  const capacity = formatAmdalnetScale(project.scale, project.scale_unit);
  const sourceUrl = `${AMDALNET_BASE_URL}/api/announcements/${id}`;
  const riskLevel = normalizeText(project.risk_level, '');
  const protectedArea = normalizeText(project.kawasan_lindung, '');

  const lines = [
    `Amdalnet public announcement of a ${docType} environmental document for a livestock business.`,
    `Document type: ${docType}`,
    kbli && `KBLI: ${kbli}`,
    capacity && `Capacity: ${capacity}`,
    normalizeText(project.registration_no, '') && `Registration no: ${normalizeText(project.registration_no, '')}`,
    normalizeText(project.authority, '') && `Approval authority level: ${normalizeText(project.authority, '')}`,
    riskLevel && riskLevel !== '-' && `Risk level: ${riskLevel}`,
    start && end && `Amdalnet announcement window: ${start} to ${end}`,
    protectedArea && `Protected area (kawasan lindung): ${protectedArea}`,
    // Labelled metadata last: the frontend note parser reads these labels to the end of the text.
    'Source Key: id_amdalnet_announcements',
    `Source Name: ${AMDALNET_SOURCE_NAME}`,
    `Source URL: ${sourceUrl}`,
    `External ID: ${id}`,
    start && `Published at: ${start}`,
    end && `Consultation deadline: ${end}`,
  ].filter(Boolean);

  return {
    external_id: id,
    project_title: title,
    location,
    country: 'Indonesia',
    activity: inferIdAmdalnetActivity(kbli, title),
    status,
    category: 'Red',
    notes: lines.join('\n'),
    capacity: capacity || null,
    source_url: sourceUrl,
    published_at: start || null,
    consultation_deadline: end || null,
  };
}

function getSourceTransformer(sourceKeyOrName) {
  const key = normalizeText(sourceKeyOrName, '');
  const transformers = {
    nc_deq_application_tracker: transformNcDeqRecord,
    us_nc_deq_application_tracker: transformNcDeqRecord,
    uk_ea_public_register: transformUkEaRecord,
    au_epbc_referrals: transformAuEpbcRecord,
    ie_epa_leap: transformIeEpaLeapRecord,
    ie_national_planning: transformIeNationalPlanningRecord,
    id_amdalnet_announcements: transformIdAmdalnetAnnouncement,
    us_arkansas_deq_pds: transformArkansasDeqRecord,
  };
  return transformers[key] || null;
}

module.exports = {
  getSourceTransformer,
  transformNcDeqRecord,
  transformUkEaRecord,
  transformAuEpbcRecord,
  transformIeEpaLeapRecord,
  transformIeNationalPlanningRecord,
  transformArkansasDeqRecord,
  transformIdAmdalnetAnnouncement,
  sanitizeAmdalnetAnnouncement,
  isAmdalnetLivestockAnnouncement,
  amdalnetDatePart,
  amdalnetStartDate,
  jakartaDateString,
};
