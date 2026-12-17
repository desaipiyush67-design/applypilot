// Daily Naukri routine: refresh profile + apply to matching jobs.
// Runs once per day (at Windows login). Use --force to run again today, --dry to search without applying.
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');

const DIR = __dirname;
const P = require('./config');
const PROFILE_DIR = path.join(DIR, 'browser-profile');
const STATE_FILE = path.join(DIR, 'state.json');
const LOG_FILE = path.join(DIR, 'applied-log.csv');
const EXTERNAL_FILE = path.join(DIR, 'external-jobs.csv');
const HR_FILE = path.join(DIR, 'hr-contacts.csv');
const SUMMARY_FILE = path.join(DIR, 'today-summary.txt');

const FORCE = process.argv.includes('--force');
const DRY = process.argv.includes('--dry');
// Daily limit counts only jobs with fewer than 100 applicants; busier "100+" jobs have their own cap.
const MAX_APPLIES = 20;
const MAX_BUSY_APPLIES = 30;
const BUSY = 100;
// One company or keyword per line; matching jobs are never applied to. Edit freely.
const BLOCKLIST_FILE = path.join(DIR, 'blocklist.txt');
const loadBlocklist = () => { try { return fs.readFileSync(BLOCKLIST_FILE, 'utf8').split(/\r?\n/).map(s => s.trim().toLowerCase()).filter(s => s && !s.startsWith('#')); } catch { return []; } };
// Fake-job patterns: paying to get hired, training-then-placement schemes, deposits and bonds.
const SCAM_FLAGS = /registration (fee|charges?)|training (fee|charges?|cost)|(pay|deposit|refundable).{0,30}(fee|amount|rs\.?|inr|₹)|security deposit|job (guarantee|assured|assurance)|100% (placement|job)|placement (assistance|guarantee|support) after|paid (training|internship)|(service|bond) agreement|bond (of|for) \d|\bbond\b.{0,20}(years?|months?)|work from home.{0,40}(earn|daily payment)|whatsapp.{0,20}(only|cv)/i;

// Search keywords and allowed cities come from config/profile.json (set by `npm run setup`).
const SEARCHES = P.searchRoles;
const CITIES = P.cities.map(c => c.toLowerCase());
const TITLE_OK = /\b(ai|a\.i\.|ml|machine learning|gen ?ai|generative|llm|python|software|sde|developer|data analyst|computer vision|backend|back end|full ?stack|data scientist|nlp|qa|quality assurance|test|tester|testing|sdet)\b/i;
const TITLE_BAD = /\b(senior|sr\.?|lead|manager|principal|architect|head|director|sales|business development|bde|bdm|account executive|customer success|support|recruiter|hr|operations|intern|internship|trainer|teacher|faculty|tele|bpo|voice|marketing|java\b(?!script)|\.net|php|salesforce|sap|unity|game|android|ios|flutter|embedded|mainframe|cobol|golang)\b|c#|c\+\+|apply via link/i;
// The job description must use at least one of the candidate's core skills...
const JD_NEED = new RegExp('\\b(' + P.coreSkills.map(x => x.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')\\b', 'i');
// ...and must not ask for 2+ years ("2+ years", "minimum 3 years", "1-3 years"). Ranges starting at 0 (0-3, 0-5) are OK.
const JD_TOO_SENIOR = /(?<!\b0\s*(?:-|to|–)\s*)\b(?:1\s*(?:-|to|–)\s*)?([2-9]|1\d)\s*\+?\s*(?:-\s*\d+\s*)?(?:years?|yrs?)\b(?:\s+of)?\s+(?:relevant\s+|hands-on\s+|professional\s+|industry\s+|work\s+)?experience|\b(?:minimum|min\.?|at least)\s+(?:of\s+)?([2-9])\s*\+?\s*(?:years?|yrs?)|\b(?:two|three|four|five|six|seven|eight|ten)\s+(?:or more\s+|\+\s*)?years|\bexperience\s*(?:required|level)?\s*[:\-–]\s*(?!0\s*(?:-|to|–))(?:1\s*(?:-|to|–)\s*)?([2-9]|1\d)\s*\+?\s*(?:-\s*\d+\s*)?(?:years?|yrs?)/i;

const today = new Date().toISOString().slice(0, 10);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rand = (a, b) => a + Math.floor(Math.random() * (b - a));

function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return { lastRun: null, seen: {} }; }
}
function saveState(s) { fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2)); }
const csv = s => `"${String(s || '').replace(/"/g, "'")}"`;
function logRow(status, job) {
  if (!fs.existsSync(LOG_FILE)) fs.writeFileSync(LOG_FILE, 'date,status,title,company,url\n');
  fs.appendFileSync(LOG_FILE, `${today},${status},${csv(job.title)},${csv(job.company)},${job.href}\n`);
}
// Recruiter emails published in a job description; emailed later with Claude after review.
function queueHrContact(job, emails, jd) {
  if (!fs.existsSync(HR_FILE)) fs.writeFileSync(HR_FILE, 'date_found,status,email,title,company,url\n');
  // Keep the JD so cold-mail.js can attach a resume tailored to it.
  const slug = String(job.company || '').replace(/[^A-Za-z0-9]+/g, '');
  if (slug && jd) fs.writeFileSync(path.join(DIR, 'resume', 'jds', slug.toLowerCase() + '.txt'), `${job.title}\n${jd}`);
  for (const e of emails) fs.appendFileSync(HR_FILE, `${today},pending,${e},${csv(job.title)},${csv(job.company)},${job.href}\n`);
}
// Jobs that only accept applications on the company's own site; applied to later with Claude.
function queueExternal(job) {
  if (!fs.existsSync(EXTERNAL_FILE)) fs.writeFileSync(EXTERNAL_FILE, 'date_found,status,title,company,url\n');
  fs.appendFileSync(EXTERNAL_FILE, `${today},pending,${csv(job.title)},${csv(job.company)},${job.href}\n`);
}

async function gotoRetry(page, url) {
  for (let i = 0; i < 8; i++) {
    try { await page.goto(url, { timeout: 45000 }); return; } catch { await sleep(20000); }
  }
  throw new Error('No internet / Naukri not reachable');
}

async function ensureLoggedIn(page) {
  await gotoRetry(page, 'https://www.naukri.com/mnjuser/profile');
  await sleep(4000);
  if (!/nlogin|login/i.test(page.url())) return;
  console.log('Not logged in. Please log in to Naukri in the opened browser window (waiting up to 10 minutes)...');
  await page.goto('https://www.naukri.com/nlogin/login');
  await page.waitForURL(/mnjuser/, { timeout: 10 * 60 * 1000 });
  await sleep(3000);
}

// Toggle a trailing full stop on the Profile summary so Naukri marks the profile as updated
//.
async function refreshProfile(page) {
  await gotoRetry(page, 'https://www.naukri.com/mnjuser/profile');
  await sleep(4000);
  await page.locator('text=Profile summary').first().click().catch(() => {});
  await sleep(1200);
  await page.evaluate(() => {
    const h = [...document.querySelectorAll('.widgetHead')].find(e => e.innerText.includes('Profile summary'));
    h.querySelector('.edit').click();
  });
  await sleep(1500);
  const ta = page.locator('textarea:visible').first();
  const cur = (await ta.inputValue()).trim();
  if (!cur) throw new Error('Profile summary is empty; not editing');
  const next = cur.endsWith('.') ? cur.slice(0, -1) : cur + '.';
  await ta.fill(next);
  await sleep(500);
  await page.locator('button:visible', { hasText: /^\s*Save\s*$/ }).last().click();
  await sleep(3000);
  console.log(`Profile summary refreshed (full stop ${cur.endsWith('.') ? 'removed' : 'added'}).`);
}

// Re-upload the main resume under a dated name (<First>_Resume_16Nov.pdf) so Naukri shows a fresh upload.
const MAIN_RESUME = path.join(DIR, 'resume', 'out', P.resumeFile);
async function uploadResume(page) {
  const d = new Date();
  const dated = path.join(DIR, 'resume', 'out', `${P.firstName}_Resume_${d.getDate()}${d.toLocaleString('en-US', { month: 'short' })}.pdf`);
  fs.copyFileSync(MAIN_RESUME, dated);
  await gotoRetry(page, 'https://www.naukri.com/mnjuser/profile');
  await sleep(4000);
  const input = page.locator('input[type=file]#attachCV, input[type=file][name*="attach" i], input[type=file]').first();
  await input.setInputFiles(dated);
  await sleep(6000);
  const shown = await page.evaluate(() => (document.querySelector('[class*=resume] [class*=name], .truncate.exten, [title$=".pdf"]')?.innerText
    || [...document.querySelectorAll('div, span')].map(e => e.innerText).find(t => /Uploaded on|\.pdf/i.test(t || '') && t.length < 120) || '').trim());
  console.log('Resume uploaded:', shown || '(could not read the file name)');
  return shown;
}

function jobOk(title, href) {
  // Range must start at 0 (0-1, 0-3, 0-5 OK) or be exactly 1; 1-3, 2-5 etc. are out.
  const r = href.match(/-(\d+)-to-(\d+)-years?-/);
  if (r && +r[1] > 0 && +r[2] > 1) return false;
  const one = href.match(/-(\d+)-years?-\d+$/);
  if (one && +one[1] > 1) return false;
  if (!CITIES.some(c => href.toLowerCase().includes(c))) return false;
  return TITLE_OK.test(title) && !TITLE_BAD.test(title);
}

async function collectJobs(page, state) {
  const jobs = new Map();
  // Sorted by newest first ("sort=f": posted minutes ago, still few applicants), then by relevance for 1 and 3 days.
  const passes = [...SEARCHES.map(q => [q, 1, '&sort=f']), ...SEARCHES.map(q => [q, 1, '']), ...SEARCHES.map(q => [q, 3, ''])];
  for (const [q, age, sort] of passes) {
    const slug = q.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    await gotoRetry(page, `https://www.naukri.com/${slug}-jobs?k=${encodeURIComponent(q)}&experience=1&jobAge=${age}${sort}`);
    await sleep(rand(4000, 7000));
    const found = await page.evaluate(() => [...document.querySelectorAll('.srp-jobtuple-wrapper')].map(w => {
      const a = w.querySelector('a.title');
      const c = w.querySelector('.comp-name, [class*=comp-name]');
      return a ? { id: w.getAttribute('data-job-id'), title: a.innerText.trim(), company: c ? c.innerText.trim() : '', href: a.href } : null;
    }).filter(Boolean));
    for (const j of found) if (j.id && !state.seen[j.id] && !jobs.has(j.id) && jobOk(j.title, j.href)) jobs.set(j.id, j);
  }
  return [...jobs.values()];
}

// Pass 1: open the job page and decide whether it fits. Returns 'eligible' or a skip reason.
async function evaluateJob(page, job) {
  await gotoRetry(page, job.href);
  await sleep(rand(4000, 7000));
  const jd = await page.evaluate(() => {
    const e = document.querySelector('[class*=job-desc], [class*=JDC]');
    return e ? e.innerText : document.body.innerText;
  });
  const blocked = loadBlocklist();
  if (blocked.some(b => (job.company + ' ' + job.title).toLowerCase().includes(b))) return 'skipped-blocklisted';
  if (SCAM_FLAGS.test(jd)) return 'skipped-scam-red-flags';
  if (JD_TOO_SENIOR.test(jd)) return 'skipped-needs-more-experience';
  if (!JD_NEED.test(jd)) return 'skipped-skill-mismatch';
  const emails = [...new Set((jd.match(/[\w.+-]+@[\w-]+\.[\w.-]+/g) || []).map(e => e.replace(/\.$/, '').toLowerCase()))]
    .filter(e => !/naukri|example|noreply|no-reply/.test(e));
  if (emails.length && !DRY) queueHrContact(job, emails, jd);
  job.hrEmails = emails;
  const pageText = await page.locator('body').innerText();
  const a = pageText.match(/Applicants?:\s*([\d,]+)\+?/i);
  // No count shown usually means a brand-new posting ("Early Applicant"), so treat it as 0.
  job.applicants = a ? +a[1].replace(/,/g, '') : 0;
  if (await page.locator('#company-site-button').count()) return 'skipped-company-site';
  const btn = page.locator('#apply-button').first();
  if (!(await btn.count())) return 'skipped-no-button';
  if (/applied/i.test(await btn.innerText())) return 'already-applied';
  return 'eligible';
}

// Pass 2: apply to a job that evaluateJob marked eligible.
async function applyTo(page, job) {
  if (DRY) return 'dry-run-would-apply';
  await gotoRetry(page, job.href);
  await sleep(rand(4000, 7000));
  const btn = page.locator('#apply-button').first();
  if (!(await btn.count())) return 'skipped-no-button';
  await btn.click();
  await sleep(6000);
  const chatbot = page.locator('[class*="chatbot_Drawer"], [class*="chatbot"]:visible');
  if (await chatbot.count()) {
    await page.keyboard.press('Escape').catch(() => {});
    return 'skipped-has-questions';
  }
  const body = await page.locator('body').innerText();
  if (/successfully applied|applied to|you have applied/i.test(body)) return 'applied';
  if (await page.locator('#apply-button, .apply-status-header, [class*=applied]').filter({ hasText: /applied/i }).count()) return 'applied';
  return 'unknown';
}

// Indeed blocks automated job pages, so only its search pages are read: builds a clickable shortlist
// (Easily apply and company-site jobs) for the user to apply to by hand.
async function indeedShortlist(page) {
  const seen = new Set(), rows = [];
  for (const q of P.searchRoles.slice(0, 8)) {
    for (const l of [P.state ? `${P.city}, ${P.state}` : P.city]) {
      try {
        await page.goto(`https://in.indeed.com/jobs?q=${encodeURIComponent(q)}&l=${encodeURIComponent(l)}&fromage=3&sort=date`, { timeout: 45000 });
        await sleep(rand(5000, 8000));
        const cards = await page.evaluate(() => [...document.querySelectorAll('[data-jk]')].map(e => {
          const card = e.closest('li, .job_seen_beacon') || e;
          return { jk: e.getAttribute('data-jk'), text: card.innerText.replace(/\s+/g, ' ').slice(0, 220) };
        }));
        for (const c of cards) {
          if (!c.jk || seen.has(c.jk) || /123456789abcdef0/.test(c.jk)) continue;
          seen.add(c.jk);
          const title = c.text.split(/ Easily apply| Urgently hiring| Often replies|₹/)[0];
          if (!TITLE_OK.test(title) || TITLE_BAD.test(c.text) || loadBlocklist().some(b => c.text.toLowerCase().includes(b))) continue;
          rows.push({ jk: c.jk, title, easy: /Easily apply/i.test(c.text), text: c.text });
        }
      } catch {}
    }
  }
  const pickd = rows.slice(0, 30);
  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const html = `<!doctype html><meta charset="utf-8"><title>Indeed shortlist ${today}</title><body style="font-family:Segoe UI,Arial;max-width:900px;margin:20px auto">
<h2>Indeed shortlist - ${today} (${pickd.length} jobs)</h2><p>Click each, check the experience asked (0-1 yr), apply with your saved resume.</p><ol>
${pickd.map(r => `<li style="margin:8px 0"><a href="https://in.indeed.com/viewjob?jk=${r.jk}" target="_blank">${esc(r.title)}</a> ${r.easy ? '<b>[Easily apply]</b>' : '[company site]'}<br><small>${esc(r.text.slice(r.title.length, 200))}</small></li>`).join('\n')}
</ol></body>`;
  fs.writeFileSync(path.join(DIR, 'indeed-shortlist.html'), html);
  return pickd.length;
}

(async () => {
  const state = loadState();
  const RESUME_ONLY = process.argv.includes('--resume-only');
  // --refresh: scheduled twice a day (09:00 and 15:00): toggle the summary full stop + upload the dated resume, nothing else.
  const REFRESH = process.argv.includes('--refresh');
  if (state.lastRun === today && !FORCE && !RESUME_ONLY && !REFRESH) { console.log('Already ran today.'); return; }

  // The daily run may already have the browser profile open: wait for it (up to ~30 min) instead of failing.
  let ctx;
  for (let i = 0; ; i++) {
    try { ctx = await chromium.launchPersistentContext(PROFILE_DIR, { channel: 'chrome', headless: false, viewport: null }); break; }
    catch (e) { if (i >= 15) throw e; console.log('Browser profile busy, retrying in 2 min...'); await sleep(120000); }
  }
  const page = ctx.pages()[0] || await ctx.newPage();
  if (RESUME_ONLY || REFRESH) {
    try {
      await ensureLoggedIn(page);
      if (REFRESH) await refreshProfile(page).catch(e => console.log('Summary refresh failed:', e.message));
      await uploadResume(page).catch(e => console.log('Resume upload failed:', e.message));
      fs.appendFileSync(path.join(DIR, 'refresh.log'), `${new Date().toISOString()} ${REFRESH ? 'refresh' : 'resume-only'} done\n`);
    } finally { await ctx.close(); }
    return;
  }
  const summary = [`Naukri daily run - ${today}${DRY ? ' (DRY RUN, nothing applied)' : ''}`, ''];
  try {
    await ensureLoggedIn(page);
    // Summary refresh + dated resume upload now run twice a day on their own (--refresh, Task Scheduler 09:00/15:00).
    summary.push('Profile refresh + resume upload: scheduled separately (09:00 and 15:00)');

    const jobs = await collectJobs(page, state);
    console.log(`Found ${jobs.length} new matching jobs.`);
    const external = [];
    const hr = [];
    const eligible = [];
    for (const job of jobs) {
      let status;
      try { status = await evaluateJob(page, job); } catch (e) { status = 'error'; }
      if (job.hrEmails && job.hrEmails.length) hr.push(`${job.hrEmails.join(', ')} - ${job.title} - ${job.company}`);
      if (status === 'eligible') { eligible.push(job); continue; }
      if (!DRY) state.seen[job.id] = status;
      logRow(status, job);
      if (status === 'skipped-company-site') { if (!DRY) queueExternal(job); external.push(`${job.title} - ${job.company}  ${job.href}`); }
      console.log(status, '-', job.title);
      await sleep(rand(1500, 3500));
    }

    // Fewest applicants first (<10, then 20, 30, 50 ...). Only jobs under 100 applicants count toward MAX_APPLIES;
    // "100+" jobs are applied to as well, under their own cap.
    eligible.sort((a, b) => a.applicants - b.applicants);
    let applied = 0, busyApplied = 0;
    for (const job of eligible) {
      const busy = job.applicants >= BUSY;
      if (busy ? busyApplied >= MAX_BUSY_APPLIES : applied >= MAX_APPLIES) continue;
      let status;
      try { status = await applyTo(page, job); } catch (e) { status = 'error'; }
      if (!DRY) state.seen[job.id] = status;
      logRow(status, job);
      if (status === 'applied' || status === 'dry-run-would-apply') {
        if (busy) busyApplied++; else applied++;
        summary.push(`APPLIED [${busy ? '100+' : job.applicants} applicants]: ${job.title} - ${job.company}  ${job.href}`);
      }
      console.log(status, '-', job.title, `(${job.applicants} applicants)`);
      await sleep(DRY ? rand(1000, 2000) : rand(20000, 50000));
    }
    const leftover = eligible.length - applied - busyApplied;
    if (leftover > 0) summary.push('', `${leftover} more eligible jobs left for tomorrow.`);
    summary.splice(2, 0, `Applications today: ${applied} (under 100 applicants) + ${busyApplied} (100+ applicants)`, '');
    if (hr.length) summary.push('', `HR EMAILS found (${hr.length}) - open Claude and say "send HR emails":`, ...hr);
    if (external.length) summary.push('', `EXTERNAL-SITE JOBS saved for later (${external.length}) - open Claude and say "apply to external jobs":`, ...external);
    try { summary.push('', `Indeed shortlist: ${await indeedShortlist(page)} jobs - see indeed-shortlist.html`); } catch (e) { summary.push('', 'Indeed shortlist failed: ' + e.message); }
    if (!DRY) state.lastRun = today;
    saveState(state);
  } catch (e) {
    summary.push('ERROR: ' + e.message);
    console.error(e);
  } finally {
    fs.writeFileSync(SUMMARY_FILE, summary.join('\r\n'));
    await ctx.close().catch(() => {});
    require('child_process').exec(`notepad "${SUMMARY_FILE}"`);
    if (fs.existsSync(path.join(DIR, 'indeed-shortlist.html'))) require('child_process').exec(`start "" "${path.join(DIR, 'indeed-shortlist.html')}"`);
  }
})();
