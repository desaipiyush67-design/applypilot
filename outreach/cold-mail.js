// Daily emails to recruiters who published their address with a job posting.
// Sources: ../hr-contacts.csv (filled by naukri.js from job descriptions) and recruiters.csv
// (addresses recruiters posted publicly, e.g. in LinkedIn hiring posts; columns date_found,status,email,title,company,url).
// node cold-mail.js            -> send today's batch (up to 20, max 2 per company)
// node cold-mail.js --preview  -> write the next batch to preview.txt without sending
// node cold-mail.js --dry-company "Name" --url https://company.com  -> print one email (with fit line) to stdout; never sends
// Tailoring: resume/jds/<co>.txt (JD) if present, else resume/companies/<co>.txt (public website text, fetched once and cached).
// Both feed tailor.js and fit-lines.js (one "I noticed <Co> <does X> — <proof>" sentence; omitted when nothing matches).
const fs = require('fs');
const path = require('path');
const nodemailer = require('nodemailer');
const { execFileSync } = require('child_process');
const { fitLine } = require('./fit-lines');

const DIR = __dirname;
const ROOT = path.join(DIR, '..');
const SOURCES = [path.join(ROOT, 'hr-contacts.csv'), path.join(DIR, 'recruiters.csv')];
const SENT_LOG = path.join(DIR, 'sent-log.csv');
const PREVIEW = path.join(DIR, 'preview.txt');
const P = require('../config');
const RESUME = path.join(ROOT, 'resume', 'out', P.resumeFile);
const PASS_FILE = path.join(ROOT, 'secrets', 'gmail-app-password.txt');
const FROM = P.email;
const PER_DAY = 20;
const PER_COMPANY = 2;
const argv = process.argv.slice(2);
const argOf = f => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : ''; };
const DRY_COMPANY = argOf('--dry-company');
const DRY_URL = argOf('--url');
const PREVIEW_MODE = argv.includes('--preview') || !!DRY_COMPANY;
const JDS = path.join(ROOT, 'resume', 'jds');
const COMPANIES = path.join(ROOT, 'resume', 'companies');
// URLs on these hosts describe the job board, not the company; use the email domain instead.
const JOB_BOARD = /(naukri|linkedin|indeed|foundit|monster|instahyre|cutshort|wellfound|angel\.co|greenhouse|lever\.co|ashbyhq|workable|smartrecruiters|iimjobs|hirist|glassdoor|internshala|keka|darwinbox|zohorecruit|myworkdayjobs|successfactors|google\.com|forms\.)/i;
const FREEMAIL = /^(gmail|googlemail|yahoo|ymail|outlook|hotmail|live|rediffmail|icloud|proton(mail)?|aol|zoho)\./i;
// Inboxes that never reach a recruiter.
const NOT_RECRUITER = /^(sales|support|help|care|press|pr|media|billing|accounts?|legal|grievances?|privacy|security|abuse|noreply|no-reply|info|hello|contact|admin|marketing|partners?)@/;

const today = new Date().toISOString().slice(0, 10);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rand = (a, b) => a + Math.floor(Math.random() * (b - a));

function parseCsv(file) {
  if (!fs.existsSync(file)) return [];
  const [head, ...lines] = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
  const cols = head.split(',');
  return lines.map(l => {
    const cells = [...l.matchAll(/"([^"]*)"|([^,]+)|(?<=,)(?=,|$)/g)].map(m => m[1] ?? m[2] ?? '');
    return Object.fromEntries(cols.map((c, i) => [c, (cells[i] || '').trim()]));
  });
}
const blocklist = () => {
  try { return fs.readFileSync(path.join(ROOT, 'blocklist.txt'), 'utf8').split(/\r?\n/).map(s => s.trim().toLowerCase()).filter(s => s && !s.startsWith('#')); } catch { return []; }
};

const slugOf = c => (c.company || '').replace(/[^A-Za-z0-9]+/g, '');

// Public website text -> short company profile (what they build, product, tech). Plain fetch, no browser, no login.
const ABOUT = /\b(we|our|build|built|platform|product|products|solution|customers?|ai|data|software|engineer|technology|automat\w*|agents?|llm|cloud|api|sensors?|iot|vision|vehicles?|analytics|search|security|inference|real[- ]time|mission|founded|helps?|enables?|powered)\b/gi;
function htmlToText(html) {
  const meta = [...html.matchAll(/<meta[^>]+(?:name|property)=["'](?:description|og:description)["'][^>]*content=["']([^"']+)/gi)].map(m => m[1]);
  const title = (html.match(/<title[^>]*>([^<]*)/i) || [])[1] || '';
  const body = html
    .replace(/<(script|style|noscript|svg|nav|footer|header|form|iframe)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|section|article|br|tr)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  const dec = s => s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;|&#x27;/g, "'").replace(/&quot;|&ldquo;|&rdquo;/g, '"')
    .replace(/&mdash;|&ndash;/g, '-').replace(/&[a-z#0-9]+;/gi, ' ');
  return { head: [title, ...meta].map(dec).map(s => s.trim()).filter(Boolean), body: dec(body) };
}
async function fetchText(url) {
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
    const r = await fetch(url, { signal: ctl.signal, redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36', 'Accept-Language': 'en' } });
    clearTimeout(t);
    if (!r.ok || !/html/i.test(r.headers.get('content-type') || '')) return null;
    return htmlToText((await r.text()).slice(0, 2_000_000));
  } catch { return null; }
}
async function companyProfile(c) {
  const slug = slugOf(c).toLowerCase();
  if (!slug) return null;
  const file = path.join(COMPANIES, slug + '.txt');
  if (fs.existsSync(file)) return file; // cached: never refetch
  const urls = [];
  try { if (c.url && /^https?:/i.test(c.url) && !JOB_BOARD.test(new URL(c.url).hostname)) urls.push(c.url, new URL(c.url).origin); } catch {}
  const dom = (c.email || '').split('@')[1];
  if (dom && !FREEMAIL.test(dom) && !/\.invalid$/.test(dom)) urls.push(`https://${dom}`, `https://www.${dom}`);
  const origins = [...new Set(urls.map(u => new URL(u).origin))];
  const tried = new Set(); const heads = []; const sents = [];
  for (const u of [...urls, ...origins.map(o => o + '/about'), ...origins.map(o => o + '/about-us')]) {
    if (tried.has(u.replace(/\/$/, ''))) continue; tried.add(u.replace(/\/$/, ''));
    const t = await fetchText(u);
    if (!t) continue;
    heads.push(...t.head);
    sents.push(...t.body.split(/\n|(?<=[.!?])\s+/).map(s => s.replace(/\s+/g, ' ').trim()).filter(s => s.length >= 40 && s.length <= 400));
    if (sents.join(' ').length > 20000) break;
  }
  // Keep the sentences that talk most about what they build; original order; ~3.5k chars.
  const uniq = [...new Set(sents)].filter(s => !heads.includes(s));
  const scored = uniq.map((s, i) => ({ s, i, n: (s.match(ABOUT) || []).length })).filter(x => x.n >= 2);
  const keep = scored.sort((a, b) => b.n - a.n || a.i - b.i);
  let out = [...new Set(heads)].join('\n'); const picked = [];
  for (const x of keep) { if (out.length + picked.reduce((n, p) => n + p.s.length + 1, 0) > 3500) break; picked.push(x); }
  out = (out + '\n' + picked.sort((a, b) => a.i - b.i).map(p => p.s).join('\n')).trim();
  if (out.length < 150) return null; // nothing useful; try again next run
  fs.mkdirSync(COMPANIES, { recursive: true });
  fs.writeFileSync(file, `# ${c.company} — public website text (${origins.join(', ')}), fetched ${today}\n${out}\n`);
  return file;
}
// JD if saved, else company profile. Returns { file, kind, fit }.
async function tailorSource(c) {
  const slug = slugOf(c).toLowerCase();
  const jd = slug && path.join(JDS, slug + '.txt');
  const file = jd && fs.existsSync(jd) ? jd : await companyProfile(c);
  if (!file) return { file: null, kind: 'none', fit: '' };
  return { file, kind: file === jd ? 'jd' : 'company', fit: fitLine(c.company, fs.readFileSync(file, 'utf8')) };
}

function compose(c, fit = '') {
  const role = c.title || P.defaultRole;
  // No posted role (title empty): ask about openings instead of referring to a posting.
  const cold = !c.title;
  const subject = cold
    ? `${P.headline} (${P.skillsTagline}) interested in ${c.company || 'your team'} - ${P.fullName}`
    : `Application: ${role} - ${P.fullName} (${P.headline}, ${P.skillsTagline})`;
  const opener = cold
    ? `I'm reaching out to ask whether ${c.company || 'your team'} has any current or upcoming openings for a ${P.defaultRole} in ${P.city}. My resume is attached.`
    : `I saw your posting for ${role}${c.company ? ` at ${c.company}` : ''} and would like to apply. My resume is attached.`;
  const cm = P.coldMail || {};
  const text = `Hi,

${opener}
${fit ? `\n${fit}\n` : ''}
${cm.intro || `I'm a ${P.headline} in ${P.city} with ${P.experienceText} of experience.`}
${(cm.highlights || []).map(h => '- ' + h).join('\n')}
${cm.sideProject ? cm.sideProject + '\n' : ''}
Notice period: ${P.noticeText}.
${P.github ? '\nGitHub: ' + P.github : ''}${P.linkedin ? '\nLinkedIn: ' + P.linkedin : ''}

Thank you for your time,
${P.fullName}
${P.signature}`;
  return { subject, text: text.replace(/\n{3,}/g, "\n\n") };
}

(async () => {
  if (DRY_COMPANY) { // preview-only: one email for a named company; nothing is read from or written to the CSVs, nothing sent
    const c = { company: DRY_COMPANY, url: DRY_URL, title: argOf('--title'), email: 'preview@example.invalid' };
    const src = await tailorSource(c); const m = compose(c, src.fit);
    console.log(`SOURCE: ${src.kind}${src.file ? ' ' + path.relative(ROOT, src.file) : ''}\nFIT: ${src.fit || '(none - line omitted)'}\nSUBJECT: ${m.subject}\n\n${m.text}`);
    return;
  }
  // Refresh bounce list first (bounces.js scans Gmail for mailer-daemon / auto-replies), then never mail a dead address again.
  try { execFileSync('node', [path.join(DIR, 'bounces.js'), '30'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch {}
  const BOUNCED = path.join(DIR, 'bounced.csv');
  const dead = new Set(fs.existsSync(BOUNCED) ? parseCsv(BOUNCED).filter(r => r.kind === 'bounce').map(r => (r.email || '').toLowerCase()) : []);
  const sent = new Set([...parseCsv(SENT_LOG).map(r => r.to), ...dead]);
  const blocked = blocklist();
  const perCompany = {};
  const batch = [];
  for (const c of SOURCES.flatMap(parseCsv)) {
    const email = (c.email || '').toLowerCase();
    if (!email || sent.has(email) || batch.some(b => b.email === email)) continue;
    if (/^skip/i.test(c.status || '')) continue;
    // status "apply-address" = the job post itself says "apply at info@/hello@..." -> allowed despite the generic prefix
    if (NOT_RECRUITER.test(email) && !/^apply-address/i.test(c.status || '')) continue;
    const key = (c.company || email.split('@')[1]).toLowerCase();
    if (blocked.some(b => key.includes(b) || email.includes(b))) continue;
    if ((perCompany[key] || 0) >= PER_COMPANY) continue;
    perCompany[key] = (perCompany[key] || 0) + 1;
    batch.push({ ...c, email });
    if (batch.length >= PER_DAY) break;
  }

  if (PREVIEW_MODE) {
    const out = [];
    for (const c of batch) {
      const src = await tailorSource(c); const m = compose(c, src.fit);
      out.push(`TO: ${c.email}\nSUBJECT: ${m.subject}\nRESUME: ${src.file ? `tailored from ${src.kind} ${path.relative(ROOT, src.file)}` : 'standard'}\nFIT: ${src.fit || '(none - line omitted)'}\n\n${m.text}\n\n${'='.repeat(70)}\n`);
    }
    fs.writeFileSync(PREVIEW, `Next batch: ${batch.length} recruiter emails (nothing sent)\n\n` + out.join('\n'));
    console.log(`Preview of ${batch.length} emails written to`, PREVIEW);
    return;
  }
  if (!batch.length) { console.log('No new recruiter emails to send.'); return; }

  const pass = fs.existsSync(PASS_FILE) ? fs.readFileSync(PASS_FILE, 'utf8').replace(/\s+/g, '') : '';
  if (pass.length !== 16) { console.error('Gmail App Password missing in', PASS_FILE); process.exit(1); }
  const mailer = nodemailer.createTransport({ service: 'gmail', auth: { user: FROM, pass } });
  if (!fs.existsSync(SENT_LOG)) fs.writeFileSync(SENT_LOG, 'date,company,to,role,status\n');

  let n = 0;
  for (const c of batch) {
    // Tailor to the saved JD (resume/jds/<co>.txt) or, failing that, the company profile (resume/companies/<co>.txt).
    const src = await tailorSource(c);
    const m = compose(c, src.fit);
    let attach = RESUME;
    if (src.file) {
      try {
        const r = JSON.parse(execFileSync('node', [path.join(ROOT, 'resume', 'tailor.js'), src.file, c.company, '--role', c.title || 'AI Engineer'], { encoding: 'utf8' }).trim().split('\n').pop());
        if (r.pdf && fs.existsSync(r.pdf)) attach = r.pdf;
      } catch { console.log('tailor failed for', c.company, '- sending standard resume'); }
    }
    try {
      await mailer.sendMail({ from: `${P.fullName} <${FROM}>`, to: c.email, subject: m.subject, text: m.text,
        attachments: [{ filename: P.resumeFile, path: attach }] });
      fs.appendFileSync(SENT_LOG, `${today},"${c.company}",${c.email},"${c.title}",sent\n`);
      n++;
      console.log('sent', c.email, '-', c.title);
    } catch (e) {
      fs.appendFileSync(SENT_LOG, `${today},"${c.company}",${c.email},"${c.title}",error ${String(e.message).slice(0, 60).replace(/[,"]/g, ' ')}\n`);
    }
    await sleep(rand(60000, 150000));
  }
  console.log(`Sent ${n} recruiter emails today.`);
})();
