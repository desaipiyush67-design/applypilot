// Shared helpers for the fast pipeline (scan.js, apply.js, run.js).
const fs = require('fs');
const path = require('path');

const ND = path.join(__dirname, '..');                       // repo root
const P = require('../config');
const FAST = __dirname;
const LOG = path.join(ND, 'outreach', 'applications-log.csv');
const APPLY_TODAY = P.pendingDir || path.join(ND, 'pending');   // LINKS.txt + resume copies for jobs you finish by hand
const PROFILE = path.join(ND, 'profiles', 'external');        // browser profile for external applies
const today = () => new Date().toISOString().slice(0, 10);
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Never apply: your current employer + profile.neverContact + blocklist.txt.
const BLOCK = [P.currentEmployer, ...(P.neverContact || [])].filter(Boolean).map(s => s.toLowerCase()).concat(
  fs.readFileSync(path.join(ND, 'blocklist.txt'), 'utf8').split(/\r?\n/).map(l => l.trim().toLowerCase()).filter(l => l && !l.startsWith('#')));
const blocked = (...s) => { const t = s.join(' ').toLowerCase(); return BLOCK.find(b => t.includes(b)) || null; };

// Already applied? URL match, or company + title match (log roles carry extra "(city; exp)" text).
function appliedRows() {
  return fs.readFileSync(LOG, 'utf8').split(/\r?\n/).slice(1).filter(Boolean).map(l => {
    const c = []; let cur = '', q = false;
    for (const ch of l) { if (ch === '"') q = !q; else if (ch === ',' && !q) { c.push(cur); cur = ''; } else cur += ch; }
    c.push(cur);
    return { co: norm(c[2]), role: norm(String(c[3] || '').replace(/\(.*$/, '')), roleFull: norm(c[3]), url: String(c[7] || '').toLowerCase().replace(/\/(apply|application)\/?$/, ''), pending: /^\s*PENDING/i.test(c[6] || '') };
  });
}
// ignorePending: rows still marked PENDING don't count (used by apply.js --retry).
function alreadyApplied(rows, company, slug, title, url, ignorePending = false) {
  const t = norm(title), co = norm(company), sl = norm(slug), u = String(url || '').toLowerCase().replace(/\/(apply|application)\/?$/, '');
  return rows.some(r => !(ignorePending && r.pending) && ((u && r.url && r.url === u) ||
    ((r.co && (r.co.includes(co) || co.includes(r.co) || r.co.includes(sl) || (sl.length > 3 && sl.includes(r.co)))) &&
     t && (r.role === t || r.roleFull.startsWith(t) || (r.role.length > 8 && t.startsWith(r.role))))));
}

// Gmail (IMAP, App Password): wait up to waitMs for an application confirmation for <company> received after sinceMs.
// Matches subject/from only (never reads unrelated mail bodies). Returns the subject or null.
async function mailConfirm(company, sinceMs, waitMs = 180000) {
  const { ImapFlow } = require(path.join(ND, 'node_modules', 'imapflow'));
  const pass = fs.readFileSync(path.join(ND, 'secrets', 'gmail-app-password.txt'), 'utf8').replace(/\s+/g, '');
  const co = norm(company).slice(0, 12);
  const ok = /thank(s| you) for (applying|your (application|interest))|application (was |has been )?(received|submitted)|we('ve| have) received your application|your application (to|for|at)|application confirmation/i;
  const end = Date.now() + waitMs;
  while (true) {
    const c = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user: require('../config').email, pass }, logger: false });
    let hit = null;
    try {
      await c.connect(); const lock = await c.getMailboxLock('INBOX');
      try {
        for await (const m of c.fetch({ since: new Date(sinceMs - 864e5) }, { envelope: true })) {
          if (!m.envelope.date || m.envelope.date.getTime() < sinceMs - 60000) continue;
          const f = (m.envelope.from && m.envelope.from[0]) || {}, subj = m.envelope.subject || '';
          if (/security code|verif|one[- ]time|otp/i.test(subj)) continue;
          if (ok.test(subj) && norm(subj + ' ' + f.name + ' ' + f.address).includes(co)) { hit = subj; break; }
        }
      } finally { lock.release(); await c.logout().catch(() => {}); }
    } catch { /* IMAP hiccup: retry until deadline */ }
    if (hit || Date.now() > end) return hit;
    await sleep(20000);
  }
}

// HTML -> plain text (Greenhouse content is HTML-escaped HTML).
const unesc = s => String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const html2text = h => unesc(unesc(h).replace(/<(br|\/p|\/li|\/h\d|\/div)[^>]*>/gi, '\n').replace(/<li[^>]*>/gi, '- ').replace(/<[^>]+>/g, '')).replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();

async function getJson(url, ms = 15000) {
  try { const r = await fetch(url, { signal: AbortSignal.timeout(ms) }); if (r.status !== 200) return null; return await r.json(); } catch { return null; }
}

// Experience gate. Returns {ok, exp}. Rejects any stated minimum >= 1 except an exact "1 year" (no plus, no range).
const WORDN = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
function experience(text) {
  const t = ' ' + String(text || '').toLowerCase().replace(/[–—]/g, '-').replace(/\b(zero|one|two|three|four|five|six|seven|eight|nine|ten)\b/g, w => WORDN[w]) + ' ';
  const found = [];
  const re = /(\d{1,2}(?:\.\d)?)\s*(\+|plus)?\s*(?:(?:-|to)\s*(\d{1,2}(?:\.\d)?)\s*\+?)?\s*(?:years?|yrs?)\b/g;
  let m;
  while ((m = re.exec(t))) {
    const ctx = t.slice(Math.max(0, m.index - 70), m.index + m[0].length + 70);
    if (!/experience|exp\b|work(ed|ing)? (in|on|with|as)|hands-on|industry|professional/.test(ctx)) continue;
    if (/(year|yr)s?[- ]?(old|degree|program|course)|-year (degree|program)|years? (ago|warranty|of age)|founded|since \d{4}|over the (last|past) \d/.test(ctx.slice(60, 140 + m[0].length))) continue;
    const lo = parseFloat(m[1]), hi = m[3] ? parseFloat(m[3]) : null, plus = !!m[2];
    const before = t.slice(Math.max(0, m.index - 25), m.index);
    const atLeast = /(at least|minimum( of)?|min\.?|more than|over)\s*$/.test(before);
    const upTo = /(up to|upto|under|less than|maximum( of)?|max\.?)\s*$/.test(before);
    if (lo > 30) continue;
    found.push({ s: m[0].trim(), lo: upTo ? 0 : lo, hi, plus: plus || atLeast, upTo });
  }
  const fresher = /\b(freshers?|fresh graduates?|new grads?|recent graduates?|graduates? of 202[4-7]|class of 202[5-7]|entry[- ]level|0 years)\b/.test(t);
  if (!found.length) return { ok: true, exp: fresher ? 'fresher' : 'not stated' };
  const bad = found.find(f => f.lo >= 2 || (f.lo >= 1 && (f.plus || (f.hi && f.hi > f.lo))));
  if (bad) return { ok: false, exp: bad.s };
  const best = found.map(f => f.s).slice(0, 2).join(' / ');
  return { ok: true, exp: best };
}

// Location gate.
const CITY_OK = /bengaluru|bangalore|hyderabad|chennai|mumbai|pune/i;
const CITY_BAD = /gurgaon|gurugram|noida|delhi|kolkata|ahmedabad|kochi|coimbatore|jaipur|indore|chandigarh|trivandrum|thiruvananthapuram|mohali|vadodara|nagpur|bhubaneswar|mysore|mysuru|visakhapatnam|lucknow/i;
const ABROAD = /united states|\busa?\b|\bu\.s\.|canada|united kingdom|\buk\b|london|europe|\beu\b|emea|germany|berlin|france|paris|spain|poland|netherlands|amsterdam|ireland|dublin|portugal|brazil|mexico|latam|argentina|colombia|philippines|singapore|australia|sydney|japan|tokyo|korea|china|vietnam|indonesia|malaysia|dubai|uae|israel|new york|san francisco|seattle|austin|toronto|americas|north america|south africa|nigeria|kenya|egypt|saudi|qatar/i;
function locationOk(loc, desc) {
  const l = String(loc || '');
  if (CITY_OK.test(l)) return { ok: true, rank: /bengaluru|bangalore/i.test(l) ? 0 : 1 };
  if (/\bindia\b/i.test(l) && !CITY_BAD.test(l)) return { ok: true, rank: 2 };
  if (CITY_BAD.test(l)) return { ok: false };
  if (/remote|anywhere|worldwide|global|distributed/i.test(l)) {
    if (/india|apac|asia|anywhere|worldwide|global/i.test(l)) return { ok: true, rank: 3 };
    if (ABROAD.test(l)) return { ok: false };
    // any other named place next to "Remote" (e.g. "Costa Rica - Remote") means remote from that country
    const rest = l.split(/[|,;/()]+|s-s/).map(s => s.trim()).filter(s => s && !/^(remote|global|anywhere|worldwide|distributed|in-office|office|hybrid|on-?site|fully remote|remote[- ]first)$/i.test(s));
    if (rest.length) return { ok: false };
    // bare "Remote": only if the JD says India/APAC/anywhere
    if (/\bindia\b|\bapac\b|anywhere in the world|work from anywhere|fully remote, global/i.test(String(desc || ''))) return { ok: true, rank: 4 };
  }
  return { ok: false };
}

const TECH = /engineer|developer|software|sde|swe|data (analyst|scientist|engineer)|machine learning|ml|ai|llm|genai|qa|quality (assurance|engineer)|test(ing)? (engineer|automation|analyst)|qa testing|tester|sdet|automation|devops|cloud|sre|site reliability|backend|back-end|frontend|front-end|full[ -]?stack|programmer/i;
const NOT_LEVEL = /senior|\bsr\.?\b|staff|principal|\blead\b|manager|director|head|architect|\bvp\b|vice president|chief|intern|internship|apprentice|\bii\b|\biii\b|\biv\b|\b(2|3|4)\b|level [2-9]/i;
const NOT_TECH = /accounting|real estate|risk|compliance|kyc|liquidity|credit|stress testing|business (analyst|systems)|ba|workday|safety|security operations|governance|support|service engineer|hardware|mechanical|electrical|civil|chemical|validation engineer|network engineer|field engineer|sales|account (executive|manager)|marketing|recruit|talent|finance|legal|counsel|customer success|customer support|support (engineer|specialist)|technical support|\bhr\b|people ops|operations (associate|executive)|business development|solutions? consultant|pre-?sales|trainer|teacher|tutor|content writer|designer|copywriter/i;
const NOT_TYPE = /\b(contract(ual|or)?|part[- ]time|freelance|temporary|temp\b|fixed[- ]term|internship|intern)\b/i;

module.exports = { fs, path, ND, FAST, LOG, APPLY_TODAY, PROFILE, today, norm, sleep, blocked, appliedRows, alreadyApplied, mailConfirm, html2text, getJson, experience, locationOk, TECH, NOT_LEVEL, NOT_TECH, NOT_TYPE };
