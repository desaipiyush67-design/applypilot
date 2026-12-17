// One command per job: JD -> tailored resume -> fill + submit (Greenhouse / Lever / Ashby) -> log.
// node fast/apply.js <queue index | job url> [--dry] [--retry]
//   --dry  fill everything, do NOT submit, screenshot to fast/dry/<co>.png, no log/LINKS writes.
// Prints ONE JSON line: {status: submitted|pending|skipped, reason, company, title, ...}
// Captcha / spam flag / video / take-home / unknown required question -> pending: LINKS.txt + resume copy, never retried.
const L = require('./lib');
const P = require('../config');
const { fs, path } = L;
const { execFileSync, execSync } = require('child_process');
const argv = process.argv.slice(2);
const DRY = argv.includes('--dry');
const RETRY = argv.includes('--retry');   // re-attempt a job whose log row is still PENDING (row is replaced, not duplicated)
const target = argv.find(a => !a.startsWith('--'));
const RULES = JSON.parse(fs.readFileSync(path.join(L.FAST, 'answers.json'), 'utf8')).rules.map(r => ({ ...r, re: new RegExp(r.q, 'i') }));
const wait = ms => new Promise(r => setTimeout(r, ms));
const out = o => { console.log(JSON.stringify(o)); process.exit(0); };

const clean = s => String(s || '').replace(/[✱*]/g, '').replace(/\s+/g, ' ').trim();
const rule = label => { const l = clean(label); return l ? RULES.find(r => r.re.test(l)) || null : null; };
// Pick an option text for a rule: opt regex first, then exact/startsWith answer text; single-option consent -> that option.
function chooseOption(r, opts) {
  const o = opts.map(clean);
  let i = -1;
  if (r.opt) i = o.findIndex(t => new RegExp(r.opt, 'i').test(t));
  if (i < 0 && r.a) i = o.findIndex(t => t.toLowerCase() === r.a.toLowerCase() || t.toLowerCase().startsWith(r.a.toLowerCase()));
  if (i < 0 && r.tick && o.length === 1) i = 0;
  return i;
}

// ---------- resolve the job ----------
function parseUrl(u) {
  let m;
  if ((m = u.match(/greenhouse\.io\/(?:embed\/job_app\?for=)?([^/?&]+)(?:\/jobs\/|&token=)(\d+)/))) return { ats: 'greenhouse', slug: m[1], id: m[2] };
  if ((m = u.match(/[?&]for=([^&]+).*[?&]token=(\d+)/))) return { ats: 'greenhouse', slug: m[1], id: m[2] };
  if ((m = u.match(/jobs\.lever\.co\/([^/]+)\/([0-9a-f-]{36})/))) return { ats: 'lever', slug: m[1], id: m[2] };
  if ((m = u.match(/jobs\.ashbyhq\.com\/([^/]+)\/([0-9a-f-]{36})/))) return { ats: 'ashby', slug: m[1], id: m[2] };
  return null;
}
async function details(j) {
  const cap = j.slug.replace(/[-_.]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  if (j.ats === 'greenhouse') {
    const x = await L.getJson(`https://boards-api.greenhouse.io/v1/boards/${j.slug}/jobs/${j.id}?questions=true`);
    if (!x) return null;
    // Demographic (e.g. MongoDB "Gender Identity", id = question id) and EEOC compliance questions render as extra selects.
    const extra = [
      ...((x.demographic_questions && x.demographic_questions.questions) || []).map(q => ({ label: q.label, required: !!q.required, fields: [{ name: String(q.id), type: q.type === 'multi_value_multi_select' ? 'multi_value_multi_select' : 'multi_value_single_select', values: (q.answer_options || []).map(o => ({ label: o.label })) }] })),
      ...(x.compliance || []).flatMap(c => c.questions || []).map(q => ({ label: q.label, required: !!q.required, fields: q.fields || [] })),
    ];
    return { company: x.company_name || cap, title: x.title, location: (x.location && x.location.name) || '', desc: L.html2text(x.content),
      url: `https://job-boards.greenhouse.io/${j.slug}/jobs/${j.id}`, questions: [...(x.questions || []), ...extra] };
  }
  if (j.ats === 'lever') {
    const x = await L.getJson(`https://api.lever.co/v0/postings/${j.slug}/${j.id}?mode=json`);
    if (!x) return null;
    return { company: cap, title: x.text, location: (x.categories && x.categories.location) || '', url: x.hostedUrl, applyUrl: x.applyUrl || x.hostedUrl + '/apply',
      desc: [L.html2text(x.description) || x.descriptionPlain, ...(x.lists || []).map(l => l.text + '\n' + L.html2text(l.content)), x.additionalPlain].filter(Boolean).join('\n') };
  }
  const b = await L.getJson(`https://api.ashbyhq.com/posting-api/job-board/${j.slug}`);
  const x = b && (b.jobs || []).find(y => y.id === j.id);
  if (!x) return null;
  return { company: cap, title: x.title, location: x.location || '', url: x.jobUrl, applyUrl: x.applyUrl || x.jobUrl + '/application', desc: x.descriptionPlain || L.html2text(x.descriptionHtml) };
}

// ---------- browser ----------
async function launch() {
  const { chromium } = require('playwright-core');
  // profiles/external unless another lane holds it (Chrome keeps lockfile open). Opening a locked profile would
  // hand our window to the other lane's browser, so use fast/profile instead.
  let dir = L.PROFILE;
  try { const f = path.join(dir, 'lockfile'); if (fs.existsSync(f)) fs.closeSync(fs.openSync(f, 'r+')); } catch { dir = path.join(L.FAST, 'profile'); }
  const ctx = await chromium.launchPersistentContext(dir, { channel: 'chrome', headless: false, viewport: null, args: ['--start-maximized'] });
  return { ctx, page: ctx.pages()[0] || await ctx.newPage(), profile: path.basename(dir) };
}

// Generic container-based filler (Lever li.application-question, Ashby _fieldEntry). Returns {filled, unknown, pending}.
async function fillContainers(p, sel, pdf, st) {
  const meta = await p.$$eval(sel, cs => cs.map(c => {
    const vis = e => e.offsetParent !== null || e.type === 'file' || e.type === 'checkbox' || e.type === 'radio';
    // question title, never a checkbox/radio option's own label
    const lab = c.querySelector('.application-label, [class*=question-title]') || [...c.querySelectorAll('label')].find(l => !l.querySelector('input[type=checkbox],input[type=radio]') && !(l.htmlFor && /checkbox|radio/.test((document.getElementById(l.htmlFor) || {}).type)));
    const first = (lab ? lab.innerText : c.innerText).split('\n').map(s => s.trim()).filter(Boolean)[0] || '';
    const q = s => [...c.querySelectorAll(s)].filter(vis);
    const txt = q('input[type=text],input[type=email],input[type=tel],input[type=url],input[type=number],input:not([type]),textarea').filter(e => e.getAttribute('role') !== 'combobox' && !/g-recaptcha|search/.test(e.name + e.id));
    const optLab = e => (e.labels && e.labels[0] ? e.labels[0].innerText : (e.closest('label') || e.parentElement).innerText).trim();
    return {
      label: first, req: /[✱*]\s*$/.test(first) || /_required|required/.test(lab ? lab.className : '') || !!c.querySelector('[required],[aria-required=true]'),
      file: q('input[type=file]').length, text: txt.length, textType: txt[0] ? (txt[0].tagName === 'TEXTAREA' ? 'textarea' : txt[0].type) : '', ph: txt[0] ? txt[0].placeholder || '' : '', filled: txt.some(e => e.value),
      select: q('select').map(s => [...s.options].map(o => o.text)).shift() || null,
      radios: q('input[type=radio]').map(optLab), checks: q('input[type=checkbox]').map(optLab),
      buttons: [...c.querySelectorAll('button')].filter(b => b.offsetParent && /^(yes|no)$/i.test(b.innerText.trim())).map(b => b.innerText.trim()),
      combo: q('input[role=combobox]').length,
    };
  }));
  for (let i = 0; i < meta.length; i++) {
    const m = meta[i], c = p.locator(sel).nth(i), label = clean(m.label);
    if (!label) continue;
    try {
      if (m.file) {
        if (/resume|cv\b/i.test(label)) { if (st.filled.includes('resume')) continue; await c.locator('input[type=file]').first().setInputFiles(pdf); st.filled.push('resume'); await wait(3000); }
        else if (m.req) st.pending.push('required upload: ' + label.slice(0, 50));
        continue;
      }
      if (m.filled) continue;
      const r = rule(label);
      if (!r) { if (m.req) st.unknown.push(label.slice(0, 80)); continue; }
      if (r.pending) { if (m.req) st.pending.push(r.pending + ': ' + label.slice(0, 50)); continue; }
      if (r.never || ((r.diversity || r.reqOnly) && !m.req)) continue;
      if (r.tick && !m.req && (m.checks.length || m.radios.length)) continue;   // optional consent: leave it
      if (m.combo) {
        const inp = c.locator('input[role=combobox]').first();
        await inp.click(); await inp.pressSequentially(r.a.split(',')[0], { delay: 40 }); await wait(1500);
        const o = p.locator('[role=option]:visible'); const texts = await o.allInnerTexts(); const k = chooseOption(r, texts);
        if (k >= 0) { await o.nth(k).click(); st.filled.push(label.slice(0, 30)); } else if (await o.count()) { await o.first().click(); st.filled.push(label.slice(0, 30) + '~'); } else if (m.req) st.unknown.push(label.slice(0, 80));
      } else if (m.text) {
        const v = m.textType === 'number' ? (r.n || r.a) : r.a;
        if (!v) { if (m.req) st.unknown.push(label.slice(0, 80)); continue; }
        if (/date|dd|mm|yyyy/i.test(m.ph) || m.textType === 'date') {   // date picker: start = today + 15 days (notice period)
          const d = new Date(Date.now() + 15 * 864e5), pad = x => String(x).padStart(2, '0');
          const inp = c.locator('input').first(); await inp.click();
          await inp.pressSequentially(/dd/i.test(m.ph) && /^dd/i.test(m.ph) ? `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}` : `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()}`, { delay: 40 });
          await p.keyboard.press('Enter'); await wait(500);
          if (!(await inp.inputValue())) { const day = p.locator(`[role=gridcell]:visible, button:visible`).filter({ hasText: new RegExp('^' + d.getDate() + '$') }).first(); if (await day.count()) await day.click(); }
          await p.keyboard.press('Escape').catch(() => {});
          if (await inp.inputValue()) st.filled.push(label.slice(0, 30)); else if (m.req) st.unknown.push(label.slice(0, 60) + ' [date]');
          continue;
        }
        await c.locator('input,textarea').filter({ hasNot: p.locator('[type=file],[type=radio],[type=checkbox]') }).first().fill(v); st.filled.push(label.slice(0, 30));
      } else if (m.select) {
        const k = chooseOption(r, m.select); if (k >= 0) { await c.locator('select').first().selectOption({ index: k }); st.filled.push(label.slice(0, 30)); } else if (m.req) st.unknown.push(label.slice(0, 80));
      } else if (m.buttons.length) {
        const k = chooseOption(r, m.buttons); if (k >= 0) { await c.locator('button', { hasText: new RegExp('^' + m.buttons[k] + '$', 'i') }).first().click(); st.filled.push(label.slice(0, 30)); } else if (m.req) st.unknown.push(label.slice(0, 80));
      } else if (m.radios.length) {
        const k = chooseOption(r, m.radios); if (k >= 0) { await c.locator('input[type=radio]').nth(k).check({ force: true }); st.filled.push(label.slice(0, 30)); } else if (m.req) st.unknown.push(label.slice(0, 80));
      } else if (m.checks.length) {
        const k = m.checks.length === 1 && r.tick ? 0 : chooseOption(r, m.checks);
        if (k >= 0) { await c.locator('input[type=checkbox]').nth(k).check({ force: true }); st.filled.push(label.slice(0, 30)); } else if (m.req) st.unknown.push(label.slice(0, 80));
      }
    } catch (e) { if (m.req) st.unknown.push(label.slice(0, 60) + ' (err)'); }
  }
}

// ---------- drivers ----------
const D = {
  // Ported from bot.js greenhouse(): ids for contact/education fields, then API questions mapped through answers.json.
  async greenhouse(p, job, pdf, st) {
    await p.goto(job.url, { waitUntil: 'domcontentloaded' }); await wait(5000);
    if (!/greenhouse\.io/.test(p.url()) || !(await p.locator('#first_name').count())) {
      await p.goto(`https://job-boards.greenhouse.io/embed/job_app?for=${job.slug}&token=${job.id}`, { waitUntil: 'domcontentloaded' }); await wait(5000);
    }
    const set = async (sel, v) => { const l = p.locator(sel); if (await l.count()) await l.first().fill(v); };
    const pick = async (loc, typed, re) => {
      await loc.click(); await p.keyboard.press('Control+A'); await p.keyboard.press('Backspace');
      if (typed) await loc.pressSequentially(typed, { delay: 40 });
      await wait(1200);
      const opts = p.locator('[role=option]:visible');
      const texts = (await opts.allInnerTexts()).map(t => t.trim());
      const i = texts.findIndex(t => re.test(t));
      if (i >= 0) { await opts.nth(i).click(); await wait(300); return texts[i]; }
      await p.keyboard.press('Escape'); return null;
    };
    await set('#first_name', P.firstName); await set('#last_name', P.lastName); await set('#email', P.email);
    if (await p.locator('#country').count()) await pick(p.locator('#country'), P.country, new RegExp('^' + P.country + '\\b(?!.*Ocean)'));
    await set('#phone', P.phone);
    if (await p.locator('#candidate-location').count()) await pick(p.locator('#candidate-location'), P.city, new RegExp(P.cityRe || P.city, 'i'));
    await p.locator('#resume').setInputFiles(pdf); st.filled.push('resume'); await wait(2500);
    if (await p.locator('#school--0').count()) { if (!(await pick(p.locator('#school--0'), P.schoolSearch || P.school, new RegExp(P.schoolSearch || P.school, 'i')))) await pick(p.locator('#school--0'), 'Other', /^Other$/); }
    if (await p.locator('#degree--0').count()) await pick(p.locator('#degree--0'), P.degreeLevel || 'Bachelor', new RegExp(P.degreeLevel || 'bachelor', 'i'));
    if (await p.locator('#discipline--0').count()) await pick(p.locator('#discipline--0'), P.discipline.split(' ')[0], new RegExp(P.discipline, 'i'));
    const std = /^(first_name|last_name|preferred_name|email|phone|resume|resume_text|cover_letter|cover_letter_text)$/;
    for (const q of job.questions || []) {
      const f = (q.fields || [])[0]; if (!f || std.test(f.name)) continue;
      const label = clean(q.label), r = rule(label);
      const loc = p.locator(`[id="${f.name}"]`);
      if (f.type === 'input_file') { if (q.required) st.pending.push('required upload: ' + label.slice(0, 50)); continue; }
      if (!r) { if (q.required) st.unknown.push(label.slice(0, 80)); continue; }
      if (r.pending) { if (q.required) st.pending.push(r.pending + ': ' + label.slice(0, 50)); continue; }
      if (r.never || ((r.diversity || r.reqOnly || r.tick) && !q.required)) continue;
      try {
        if (/single_select|multi_select/.test(f.type)) {
          const vals = (f.values || []).map(v => v.label);
          const k = chooseOption(r, vals);
          if (k < 0) { if (q.required) st.unknown.push(label.slice(0, 80) + ' [no option]'); continue; }
          if (f.type === 'multi_value_multi_select') {
            const cb = p.locator(`input[type=checkbox][id*="${f.name}"]`).nth(k);
            if (await cb.count()) { await cb.check({ force: true }); st.filled.push(label.slice(0, 30)); continue; }
          }
          const typed = vals.length > 8 ? vals[k].slice(0, 20) : '';
          const esc = vals[k].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          if (await pick(loc, typed, new RegExp('^' + esc + '$', 'i'))) st.filled.push(label.slice(0, 30)); else if (q.required) st.unknown.push(label.slice(0, 80) + ' [pick failed]');
        } else {
          const v = f.type === 'input_text' && /number|how many/i.test(label) ? (r.n || r.a) : r.a;
          if (await loc.count()) { await loc.fill(v); st.filled.push(label.slice(0, 30)); } else if (q.required) st.unknown.push(label.slice(0, 80) + ' [no field]');
        }
      } catch (e) { if (q.required) st.unknown.push(label.slice(0, 60) + ' (err)'); }
    }
    // Required consent checkboxes from data_compliance / GDPR blocks (never optional marketing ones).
    for (const cb of await p.locator('input[type=checkbox]').all()) {
      const info = await cb.evaluate(e => ({ req: e.required || e.getAttribute('aria-required') === 'true', label: (e.labels && e.labels[0] ? e.labels[0].innerText : e.parentElement.innerText).slice(0, 200), checked: e.checked }));
      const r = rule(info.label);
      if (info.req && !info.checked && r && r.tick) { await cb.check({ force: true }); st.filled.push('consent'); }
    }
    const empty = await p.evaluate(() => [...document.querySelectorAll('input, textarea')].filter(e => e.offsetParent && (e.getAttribute('aria-required') === 'true' || e.required) && e.type !== 'file').filter(e => { if (e.type === 'checkbox') return !e.checked; if (e.value) return false; let c = e; for (let i = 0; i < 3; i++) c = c.parentElement; return /Select\.\.\./.test(c.innerText) || !e.getAttribute('role'); }).map(e => (e.labels && e.labels[0] ? e.labels[0].innerText : e.id).replace(/\s+/g, ' ').slice(0, 70)));
    st.empty = empty.filter(Boolean);
  },
  async lever(p, job, pdf, st) {
    await p.goto(job.applyUrl, { waitUntil: 'domcontentloaded' }); await wait(4000);
    await p.setInputFiles('input[name=resume]', pdf); st.filled.push('resume'); await wait(5000);   // Lever autofills from the resume; overwrite below
    const set = async (sel, v) => { const l = p.locator(sel).first(); if (await l.count()) { await l.fill(''); await l.fill(v); } };
    await set('input[name=name]', P.fullName); await set('input[name=email]', P.email);
    await set('input[name=phone]', P.phoneIntl); await set('input[name=org]', P.currentEmployer || '');
    await set('input[name="urls[LinkedIn]"]', P.linkedin || '');
    await set('input[name="urls[GitHub]"]', P.github || '');
    const loc = p.locator('input[name=location]');
    for (let k = 0; k < 2 && await loc.count(); k++) {
      await loc.click(); await loc.fill(''); await loc.pressSequentially(P.city, { delay: 80 });
      const o = p.locator('.dropdown-results .dropdown-location').first();
      await o.waitFor({ state: 'visible', timeout: 8000 }).catch(() => {});
      if (await o.count()) await o.click();
      await wait(800);
      if (await loc.inputValue()) break;
    }
    await fillContainers(p, 'li.application-question', pdf, st);
    st.empty = await p.$$eval('[required]', els => els.filter(e => e.offsetParent && e.type !== 'file' && (e.type === 'checkbox' || e.type === 'radio' ? !document.querySelector(`input[name="${e.name}"]:checked`) : !e.value)).map(e => (e.closest('li') || e).innerText.split('\n')[0].slice(0, 70)));
  },
  async ashby(p, job, pdf, st) {
    await p.goto(job.applyUrl, { waitUntil: 'domcontentloaded' }); await wait(5000);
    if (!(await p.locator('#_systemfield_name').count())) { const t = p.getByRole('tab', { name: /application/i }); if (await t.count()) { await t.first().click(); await wait(2500); } }
    // Resume first (Ashby may autofill from it), then everything else.
    const r = p.locator('#_systemfield_resume'); if (await r.count()) { await r.setInputFiles(pdf); st.filled.push('resume'); await wait(5000); }
    await fillContainers(p, 'div[class*="_fieldEntry"]', pdf, st);
    // Acknowledgement blocks ("I hereby certify... [ ] I confirm") live outside field entries and are required.
    for (const cb of await p.locator('#form input[type=checkbox], form input[type=checkbox]').all()) {
      const info = await cb.evaluate(e => { let c = e; for (let i = 0; i < 4 && c.parentElement && c.innerText.length < 80; i++) c = c.parentElement; return { inEntry: !!e.closest('div[class*="_fieldEntry"]'), checked: e.checked, text: (c.innerText || '').replace(/\s+/g, ' ').slice(0, 700) }; });
      if (info.inEntry || info.checked) continue;
      const r = rule(info.text);
      if (r && r.never) continue;
      if (r && r.tick) { await cb.check({ force: true }); st.filled.push('acknowledgement'); }
      else st.unknown.push('acknowledgement: ' + info.text.slice(0, 60));
    }
    st.empty = await p.$$eval('input[required],textarea[required]', es => es.filter(e => e.offsetParent && e.type !== 'file' && !e.value && !/recaptcha/.test(e.name)).map(e => ((e.closest('[class*=_fieldEntry]') || e.parentElement).innerText || e.name).split('\n')[0].slice(0, 70)));
    // required checkbox groups (Ashby marks them only with * on the title, no required attribute)
    st.empty.push(...await p.$$eval('div[class*="_fieldEntry"]', cs => cs.filter(c => { const t = c.innerText.split('\n').filter(Boolean)[0] || ''; const cb = c.querySelectorAll('input[type=checkbox]'); return cb.length && /\*\s*$/.test(t) && ![...cb].some(x => x.checked); }).map(c => c.innerText.split('\n')[0].slice(0, 70))));
  },
};

// Greenhouse security code: poll Gmail (otp.js, IMAP) for a code sent after t0 that we have not used yet.
async function greenhouseCode(t0, used) {
  for (let k = 0; k < 12; k++) {   // ~2 min
    await wait(10000);
    const mins = Math.ceil((Date.now() - t0) / 60000) + 1;
    let code = '';
    try { code = execSync(`node "${path.join(L.ND, 'outreach', 'otp.js')}" greenhouse ${mins}`, { timeout: 60000 }).toString().trim().split(/\s+/).pop(); } catch {}
    if (/^[A-Za-z0-9]{6,10}$/.test(code) && !used.includes(code)) return code;
  }
  return null;
}

async function submit(p, ats, company) {
  const t0 = Date.now(), used = [];
  const btn = p.getByRole('button', { name: /submit application|^submit$|^apply$/i }).last();
  await btn.click({ timeout: 15000 });
  const OKTXT = /thank you for (applying|your (application|interest))|application (has been |was )?(successfully )?(submitted|received)|we('ve| have) received your application/i;
  for (let i = 0; i < 25; i++) {
    await wait(2000);
    let s;
    try {
      s = await p.evaluate(() => ({
        url: location.href, t: document.body.innerText,
        sec: [...document.querySelectorAll('input[id^="security-input"], input[name*=security_code], input[id*=security_code]')].some(e => e.offsetParent),
        btn: [...document.querySelectorAll('button')].some(b => b.offsetParent && /submit application|^submit$/i.test(b.innerText.trim())),
        cap: [...document.querySelectorAll('iframe[src*=hcaptcha], iframe[src*="recaptcha/api2/bframe"], iframe[src*=challenges.cloudflare]')].filter(x => x.offsetHeight > 100 && x.offsetWidth > 100).length,
      }));
    } catch { continue; }
    // The JD sits at the top of the page and the form (and its messages) at the bottom: look at the tail for form state.
    const tail = s.t.slice(-2500);
    if (process.env.FAST_DEBUG) console.error(i, s.url.slice(-40), 'sec', s.sec, 'btn', s.btn, 'secTxt', /security code/i.test(s.t), JSON.stringify(tail.slice(-300)));
    if (/confirmation|\/thanks/.test(s.url) || (OKTXT.test(s.t.slice(0, 3000)) && !s.btn)) return { ok: true, how: 'confirmation page' };
    if (/flagged as (possible )?spam|marked as spam|suspicious activity|unable to submit your application|couldn.t submit/i.test(tail)) return { ok: false, reason: 'spam flag' };
    if (s.cap) return { ok: false, reason: 'captcha' };
    if (ats === 'greenhouse' && (s.sec || /security code/i.test(tail))) {
      if (used.length >= 2) return { ok: false, reason: 'security code rejected' };
      const code = await greenhouseCode(t0, used);
      if (!code) return { ok: false, reason: 'security code email not received' };
      used.push(code);
      const boxes = p.locator('input[id^="security-input"]');
      if (await boxes.count() > 1) { await boxes.first().click(); await p.keyboard.type(code, { delay: 120 }); }
      else if (await boxes.count()) await boxes.first().fill(code);
      else { const f = p.locator('input[name*=security_code], input[id*=security_code]').first(); if (await f.count()) await f.fill(code); else return { ok: false, reason: 'security code field not found' }; }
      await wait(1000);
      await p.getByRole('button', { name: /submit application/i }).first().click().catch(() => {});
      await wait(6000);
      continue;
    }
  }
  // Unclear: wait up to 3 min for a "Thank you for applying to <company>" email before calling it pending.
  const mail = await L.mailConfirm(company, t0, 420000).catch(() => null);
  if (mail) return { ok: true, how: 'email: ' + mail.slice(0, 80) };
  const t = await p.evaluate(() => document.body.innerText.slice(-2500)).catch(() => '');
  const errs = (t.match(/[^\n]*(required|invalid|error)[^\n]*/gi) || []).slice(0, 2).join('; ');
  return { ok: false, reason: 'not confirmed' + (errs ? ': ' + errs.slice(0, 120) : '') };
}

// ---------- logging ----------
function backupOnce() {
  const f = path.join(L.ND, 'outreach', `applications-log.backup-${L.today().replace(/-/g, '')}-fast.csv`);
  if (!fs.existsSync(f)) fs.copyFileSync(L.LOG, f);
}
const csvq = s => `"${String(s ?? '').replace(/"/g, "'")}"`;
// A retry replaces this job's earlier PENDING row (same URL) instead of adding a second row.
function logRow(job, resumeNote, status) {
  backupOnce();
  const atsName = { greenhouse: 'Greenhouse', lever: 'Lever', ashby: 'Ashby' }[job.ats];
  const row = [L.today(), `Fast scan (${atsName})`, job.company, `${job.title} (${job.location}; exp ${job.exp})`, `${atsName} (company board)`, resumeNote, status, job.url].map(csvq).join(',');
  const lines = fs.readFileSync(L.LOG, 'utf8').split('\n');
  const k = lines.findIndex(l => l.includes(job.url) && /,"?PENDING/.test(l));
  if (k >= 0) { lines[k] = row; fs.writeFileSync(L.LOG, lines.join('\n')); }
  else fs.appendFileSync(L.LOG, row + '\n');
}
// Submitted on a retry: tag the old LINKS.txt entry so the user doesn't do it by hand.
function linksDone(job) {
  const f = path.join(L.APPLY_TODAY, 'LINKS.txt'); if (!fs.existsSync(f)) return;
  const txt = fs.readFileSync(f, 'utf8'), u = job.applyUrl || job.url;
  const lines = txt.split('\n').map(l => (l.trim() === u || l.trim() === job.url) && !/\[DONE/.test(l) ? l + `   [DONE ${L.today()} - submitted by bot, nothing to do]` : l);
  fs.writeFileSync(f, lines.join('\n'));
}
function pendingLinks(job, pdf, reason) {
  const dir = path.join(L.APPLY_TODAY, job.slugCo); fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(pdf, path.join(dir, P.resumeFile));
  const f = path.join(L.APPLY_TODAY, 'LINKS.txt');
  const txt = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
  if (txt.includes(job.applyUrl || job.url)) return;   // already listed from an earlier attempt
  const n = (txt.match(/^\d+\./gm) || []).length + 1;
  const head = `--- ${new Date().toDateString().slice(4)} (fast pipeline) ---`;
  fs.appendFileSync(f, (txt.includes(head) ? '' : `\n${head}\n`) + `${n}. ${job.company} - ${job.title} (${job.location}; exp ${job.exp}) - ${reason}. Form left unfinished: open the link, fill with the standard answers, upload the resume.\n   ${job.applyUrl || job.url}\n   Resume: ${job.slugCo} folder\n\n`);
}

// ---------- main ----------
(async () => {
  if (!target) out({ status: 'skipped', reason: 'usage: apply.js <queue index | url> [--dry]' });
  let q;
  if (/^\d+$/.test(target)) { const Q = JSON.parse(fs.readFileSync(path.join(L.FAST, 'queue.json'), 'utf8')); q = Q[+target]; if (!q) out({ status: 'skipped', reason: 'no queue item ' + target }); }
  else { q = parseUrl(target); if (!q) out({ status: 'skipped', reason: 'unsupported url (Greenhouse/Lever/Ashby only)' }); }
  const d = await details(q);
  if (!d) out({ status: 'skipped', reason: 'posting not found / closed', company: q.company || q.slug });
  const job = { ...q, ...d, company: q.company || d.company };
  const base = { company: job.company, title: job.title };
  const b = L.blocked(job.company, job.slug, job.title); if (b) out({ status: 'skipped', reason: 'blocklist: ' + b, ...base });
  const ex = L.experience(job.desc); job.exp = ex.exp;
  // --allow-1yr: user OK'd ranges that start at exactly 1 yr (e.g. 1-3) for this job
  if (!ex.ok && argv.includes('--allow-1yr') && (/^1\s*(\+|[-–]|to\b|$)/.test(String(ex.exp).trim()) || /\b1\s*(year|yr)?s?\s*(to|-|–)\s*\d+\s*(years|yrs)/i.test(job.desc || ''))) ex.ok = true;
  if (!ex.ok && !DRY) out({ status: 'skipped', reason: 'experience ' + ex.exp, ...base });   // --dry still fills (form test only)
  if (L.alreadyApplied(L.appliedRows(), job.company, job.slug, job.title, job.url, RETRY)) out({ status: 'skipped', reason: 'already in applications-log', ...base });
  // --retry safety (10 Dec GitLab duplicate): a "not confirmed" run may still have gone through. If a confirmation mail
  // from this company arrived in the last 48 h, do NOT re-submit.
  if (RETRY && !DRY) { const m = await L.mailConfirm(job.company, Date.now() - 48 * 3600e3, 0).catch(() => null); if (m) out({ status: 'skipped', reason: 'retry blocked: confirmation mail already received: ' + m.slice(0, 80), ...base }); }

  // JD -> resume/jds/<co>.txt -> tailor.js
  const co = L.norm(job.company); job.slugCo = job.company.replace(/[^A-Za-z0-9]+/g, '');
  const jdFile = path.join(L.ND, 'resume', 'jds', co + '.txt');
  fs.writeFileSync(jdFile, `${job.title}\n${job.company} - ${job.location}\n${job.url}\n\n${job.desc}\n`);
  let t;
  try { t = JSON.parse(execFileSync('node', [path.join(L.ND, 'resume', 'tailor.js'), jdFile, job.company, '--role', job.title], { cwd: path.join(L.ND, 'resume') }).toString().trim().split('\n').pop()); }
  catch (e) { out({ status: 'pending', reason: 'tailor.js failed: ' + String(e.message).slice(0, 80), ...base }); }
  const pdf = path.isAbsolute(t.pdf) ? t.pdf : path.join(L.ND, 'resume', t.pdf);
  if (path.basename(pdf) !== P.resumeFile) out({ status: 'pending', reason: 'resume name has company', ...base });
  const resumeNote = `out/upload/${job.slugCo}/${P.resumeFile} (${t.match}%)`;

  const st = { filled: [], unknown: [], pending: [], empty: [] };
  const finish = (status, reason, extra = {}) => {
    if (!DRY) {
      if (status === 'submitted') { logRow(job, resumeNote, 'submitted' + (extra.how ? ' - ' + extra.how : '')); linksDone(job); }
      if (status === 'pending') { logRow(job, resumeNote, 'PENDING - ' + reason); pendingLinks(job, pdf, reason); }
    }
    out({ status: DRY ? 'dry-' + status : status, reason, ...base, ats: job.ats, exp: job.exp, match: t.match, missing: t.missing, unknown: st.unknown, empty: st.empty, filled: st.filled.length, ...extra });
  };

  // Greenhouse: required questions are in the API, so an unanswerable form is pending without opening a browser.
  if (job.ats === 'greenhouse' && !DRY) {
    for (const qq of job.questions) {
      const f = (qq.fields || [])[0]; if (!qq.required || !f || /^(first_name|last_name|email|phone|resume|resume_text)$/.test(f.name)) continue;
      const r = rule(qq.label);
      if (!r) st.unknown.push(clean(qq.label).slice(0, 80)); else if (r.pending) st.pending.push(r.pending);
    }
    if (st.pending.length || st.unknown.length) finish('pending', st.pending[0] || 'unknown required question: ' + st.unknown[0]);
  }

  const { ctx, page, profile } = await launch();
  let res;
  try {
    await D[job.ats](page, job, pdf, st);
    const attached = new RegExp(P.resumeFile.replace('.pdf', ''), 'i').test(await page.evaluate(() => document.body.innerText + [...document.querySelectorAll('input[type=file]')].map(e => e.files && e.files[0] ? e.files[0].name : '').join(' ')));
    if (DRY) {
      fs.mkdirSync(path.join(L.FAST, 'dry'), { recursive: true });
      const shot = path.join(L.FAST, 'dry', `${job.ats}-${job.slugCo}.png`);
      await page.screenshot({ path: shot, fullPage: true });
      res = ['ok', (st.pending[0] || (st.unknown.length ? 'unknown required: ' + st.unknown.join(' | ') : '') || (st.empty.length ? 'empty required: ' + st.empty.join(' | ') : '') || 'ready to submit'), { attached, profile, shot }];
    } else if (!attached) res = ['pending', 'resume not attached'];
    else if (st.pending.length) res = ['pending', st.pending[0]];
    else if (st.unknown.length) res = ['pending', 'unknown required question: ' + st.unknown[0]];
    else if (st.empty.length) res = ['pending', 'required field empty: ' + st.empty[0]];
    else {
      const s = await submit(page, job.ats, job.company);
      res = s.ok ? ['submitted', 'confirmed', { how: s.how }] : ['pending', s.reason];
      if (!s.ok) { fs.mkdirSync(path.join(L.FAST, 'dry'), { recursive: true }); await page.screenshot({ path: path.join(L.FAST, 'dry', `fail-${job.slugCo}.png`), fullPage: true }).catch(() => {}); }
    }
  } catch (e) { res = ['pending', 'driver error: ' + String(e.message).split('\n')[0].slice(0, 100)]; }
  await ctx.close().catch(() => {});
  if (DRY) finish(res[1] === 'ready to submit' ? 'ready' : 'pending', res[1], res[2]);
  finish(res[0], res[1], res[2]);
})().catch(e => out({ status: 'pending', reason: 'error: ' + String(e.message).slice(0, 150) }));
