// One-command scan of public ATS APIs (Greenhouse, Lever, Ashby) -> fast/queue.json
// node fast/scan.js [--days 3] [--discover] [--all]
//   --discover  probe every slug in boards.json "candidates" on all 3 ATS and save which ones exist (run occasionally)
//   --all       also print rejected postings with the reason (debug)
const L = require('./lib');
const { fs, path } = L;
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const DAYS = +opt('--days', 3);
const CONC = 10;
const BFILE = path.join(L.FAST, 'boards.json');

async function pool(items, fn, n = CONC) {
  let i = 0; const out = [];
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}

const API = {
  greenhouse: s => `https://boards-api.greenhouse.io/v1/boards/${s}/jobs?content=true`,
  lever: s => `https://api.lever.co/v0/postings/${s}?mode=json`,
  ashby: s => `https://api.ashbyhq.com/posting-api/job-board/${s}`,
};

// Normalise each ATS posting to {ats, slug, company, title, url, location, posted, desc, type}
function normalise(ats, slug, data) {
  const cap = slug.replace(/[-_.]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  if (ats === 'greenhouse') return (data.jobs || []).map(x => ({
    ats, slug, id: String(x.id), company: x.company_name || cap, title: x.title || '',
    url: `https://job-boards.greenhouse.io/${slug}/jobs/${x.id}`,
    location: [(x.location && x.location.name) || '', ...(x.offices || []).map(o => o.name || '')].join(' | '),
    posted: (x.first_published || x.updated_at || '').slice(0, 10), updated: (x.updated_at || '').slice(0, 10),
    desc: L.html2text(x.content), type: '',
  }));
  if (ats === 'lever') return (Array.isArray(data) ? data : []).map(x => ({
    ats, slug, id: x.id, company: cap, title: x.text || '', url: x.hostedUrl,
    location: [x.categories && x.categories.location, ...((x.categories && x.categories.allLocations) || []), x.workplaceType === 'remote' ? 'Remote' : '', x.country].filter(Boolean).join(' | '),
    posted: x.createdAt ? new Date(x.createdAt).toISOString().slice(0, 10) : '', updated: '',
    desc: [L.html2text(x.description) || x.descriptionPlain, ...(x.lists || []).map(l => l.text + '\n' + L.html2text(l.content)), x.additionalPlain].filter(Boolean).join('\n'),
    type: (x.categories && x.categories.commitment) || '',
  }));
  if (ats === 'ashby') return (data.jobs || []).filter(x => x.isListed !== false).map(x => ({
    ats, slug, id: x.id, company: cap, title: x.title || '', url: x.jobUrl,
    location: [x.location, ...(x.secondaryLocations || []).map(l => l.location), x.address && x.address.postalAddress && x.address.postalAddress.addressCountry, x.isRemote ? 'Remote' : '', x.workplaceType === 'Remote' ? 'Remote' : ''].filter(Boolean).join(' | '),
    posted: (x.publishedAt || '').slice(0, 10), updated: '',
    desc: x.descriptionPlain || L.html2text(x.descriptionHtml), type: x.employmentType || '',
  }));
  return [];
}

async function discover(b) {
  const cands = b.candidates;
  const res = { greenhouse: [], lever: [], ashby: [] };
  const tasks = cands.flatMap(s => Object.keys(API).map(a => [a, s]));
  await pool(tasks, async ([a, s]) => {
    const j = await L.getJson(API[a](s).replace('?content=true', ''), 12000);
    const n = j ? (Array.isArray(j) ? j.length : (j.jobs || []).length) : -1;
    if (n > 0) res[a].push(s);
  }, 20);
  for (const a of Object.keys(res)) b[a] = [...new Set(res[a])].sort();
  b.discovered = L.today();
  fs.writeFileSync(BFILE, JSON.stringify(b));
  console.log(`discover: greenhouse ${b.greenhouse.length}, lever ${b.lever.length}, ashby ${b.ashby.length} (of ${cands.length} candidates)`);
}

(async () => {
  const t0 = Date.now();
  const boards = JSON.parse(fs.readFileSync(BFILE, 'utf8'));
  if (argv.includes('--discover') || !(boards.greenhouse.length + boards.lever.length + boards.ashby.length)) await discover(boards);

  const tasks = ['greenhouse', 'lever', 'ashby'].flatMap(a => boards[a].map(s => [a, s]));
  let fetched = 0, failed = 0;
  const posts = (await pool(tasks, async ([a, s]) => {
    const j = await L.getJson(API[a](s));
    if (!j) { failed++; return []; }
    fetched++; return normalise(a, s, j);
  })).flat();

  const cutoff = new Date(Date.now() - DAYS * 864e5).toISOString().slice(0, 10);
  const maxAge = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const rows = L.appliedRows();
  const keep = [], why = {};
  const rej = (p, r) => { why[r] = (why[r] || 0) + 1; if (argv.includes('--all')) console.log('x', r.padEnd(10), p.company, '|', p.title, '|', p.location.slice(0, 50)); };
  const seen = new Set();
  for (const p of posts) {
    const k = p.ats + p.slug + p.title + p.location; if (seen.has(k)) { rej(p, 'dup-post'); continue; } seen.add(k);
    const recent = (p.posted && p.posted >= cutoff) || (p.updated && p.updated >= cutoff);
    if (!recent) { rej(p, 'old'); continue; }
    if (p.posted && p.posted < maxAge) { rej(p, 'stale>30d'); continue; }   // first published > 30 days ago (only "updated" recently)
    const loc = L.locationOk(p.location, p.desc); if (!loc.ok) { rej(p, 'location'); continue; }
    if (!L.TECH.test(p.title) || L.NOT_TECH.test(p.title)) { rej(p, 'not-tech'); continue; }
    if (L.NOT_LEVEL.test(p.title)) { rej(p, 'level'); continue; }
    if (L.NOT_TYPE.test(p.title + ' ' + p.type) || /\b(this is a|is a|for a) (contract|part[- ]time|freelance|temporary)\b|contract (role|position|basis)|part[- ]time (role|position)/i.test(p.desc)) { rej(p, 'type'); continue; }
    const b = L.blocked(p.company, p.slug, p.title); if (b) { rej(p, 'blocked'); continue; }
    const ex = L.experience(p.desc); if (!ex.ok) { rej(p, 'exp'); continue; }
    if (L.alreadyApplied(rows, p.company, p.slug, p.title, p.url)) { rej(p, 'applied'); continue; }
    keep.push({ ats: p.ats, company: p.company, slug: p.slug, id: p.id, title: p.title, url: p.url, location: p.location.replace(/\s*\|\s*$/, '').slice(0, 120), exp: ex.exp, posted: p.posted || p.updated, _rank: loc.rank });
  }
  // Bengaluru first, then other allowed cities, India, remote; stated-entry exp before "not stated"; newest first.
  keep.sort((a, b) => a._rank - b._rank || (a.exp === 'not stated') - (b.exp === 'not stated') || b.posted.localeCompare(a.posted));
  keep.forEach(k => delete k._rank);
  fs.writeFileSync(path.join(L.FAST, 'queue.json'), JSON.stringify(keep, null, 1));
  if (argv.includes('--list')) keep.forEach((k, i) => console.log(i, k.ats, '|', k.company, '|', k.title, '|', k.location.slice(0, 40), '|', k.exp, '|', k.posted));
  console.log(`scan: ${keep.length} queued from ${posts.length} postings (${fetched} boards ok, ${failed} failed, last ${DAYS}d) in ${((Date.now() - t0) / 1000).toFixed(0)}s; rejected ${JSON.stringify(why)}`);
  process.exit(0);
})();
