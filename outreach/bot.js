// Stand-alone outreach bot (no MCP): node bot.js <command> '<json args>'
// Uses the same Chrome profile as naukri.js (Naukri, LinkedIn, Gmail logins persist there).
// Commands: jd {id} | people {query, company, max} | connect {people:[...]} | otp {q} | greenhouse {url, resume, answers} | submit {url}
const { chromium } = require('playwright-core');
const fs = require('fs');
const P = require('../config');
(async () => {
  const ROOT = require('path').join(__dirname, '..');
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const jitter = (a, b) => wait(a + Math.floor(Math.random() * (b - a)));
  const csvq = s => `"${String(s ?? '').replace(/"/g, "'")}"`;
  const today = () => new Date().toISOString().slice(0, 10);
  const SENIOR = /(talent|recruit|hr\b|human resources|people|hiring|engineering manager|manager|head|director|lead|principal|staff|architect|senior|sr\.?|cto|ceo|founder|co-founder|vp)/i;
  const PEER = /(junior|jr\.?|intern|trainee|fresher|graduate engineer|associate (software|engineer|developer)|student)/i;

  const H = {
    // LinkedIn job: title, company, applicants, easy apply?, experience lines, hiring team, JD requirements.
    async jd(p, id) {
      await p.goto(`https://www.linkedin.com/jobs/view/${id}/`);
      await jitter(5000, 7000);
      return p.evaluate(() => {
        const t = document.body.innerText;
        const i = t.indexOf('About the job');
        const head = t.slice(Math.max(0, i - 900), i).replace(/\s+/g, ' ');
        const jd = t.slice(i, i + 9000);
        const team = [...document.querySelectorAll('a[href*="/in/"]')].filter(a => { let p = a; for (let k = 0; k < 8 && p; k++) { p = p.parentElement; if (p && /Meet the hiring team/.test(p.innerText)) return true; } return false; }).map(a => a.href.split('?')[0] + ' ' + a.innerText.replace(/\s+/g, ' ').slice(0, 70));
        return {
          head: head.slice(-260),
          easy: /Easy Apply/.test(head),
          exp: [...new Set(jd.match(/\b\d+\s*\+?\s*(?:-|to)?\s*\d*\s*\+?\s*years?[^\n.]{0,40}/gi) || [])].slice(0, 4),
          team: [...new Set(team)].slice(0, 3),
          req: (jd.match(/(Qualifications|Requirements|What you.ll bring|You have|Must have)[\s\S]{0,900}/i) || [''])[0].replace(/\s+/g, ' '),
        };
      });
    },

    // People search; keeps only senior/HR/lead titles at the company, drops peers.
    async people(p, query, company, max = 6) {
      await p.goto(`https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(query)}`);
      await jitter(5500, 8000);
      const rows = await p.evaluate(() => {
        const seen = new Set();
        return [...document.querySelectorAll('a[href*="/in/"]')].map(a => {
          const href = a.href.split('?')[0];
          if (seen.has(href)) return null; seen.add(href);
          let c = a; for (let i = 0; i < 8 && c && c.innerText.length < 60; i++) c = c.parentElement;
          return { href, text: c ? c.innerText.replace(/\s+/g, ' ').slice(0, 220) : '' };
        }).filter(Boolean);
      });
      const co = company.toLowerCase();
      return rows.filter(r => r.text.toLowerCase().includes(co) && SENIOR.test(r.text) && !PEER.test(r.text) && !P.blockRe.test(r.text))
        .slice(0, max).map(r => r.href + ' | ' + r.text.slice(0, 150));
    },

    // Send connection requests with a note; logs each to linkedin-outreach.csv.
    // people: [{url, name, role, company, why, job, note}]
    async connect(p, people) {
      const out = [];
      for (const x of people) {
        try {
          // Never contact anyone at your current employer / neverContact list, by listed company or by their profile.
          if (P.blockRe.test([x.company, x.role, x.url, x.note].join(' '))) { out.push(x.name + ': BLOCKED (never-contact list)'); continue; }
          await p.goto(x.url); await jitter(5500, 8500);
          const main = p.locator('main');
          if (P.blockRe.test((await main.innerText()).slice(0, 2000))) { out.push(x.name + ': BLOCKED (never-contact company on profile)'); continue; }
          // Wrong-person guard: the page also lists other people ("People you may know"), each with their own
          // "Invite <name> to connect" button. Only click the button carrying THIS profile's name, and only if
          // that name matches the person we meant to contact.
          const shown = (await p.title()).replace(/^(d+)s*/, '').split('|')[0].trim();
          const norm = s => String(s || '').toLowerCase().replace(/[^a-z ]/g, '').trim().split(/s+/);
          const [want, got] = [norm(x.name), norm(shown)];
          if (!shown || want[0] !== got[0] || (want.length > 1 && got.length > 1 && want[want.length - 1] !== got[got.length - 1])) { out.push(x.name + ': SKIPPED - profile shows "' + shown + '" (name mismatch)'); continue; }
          if (await main.locator(`[aria-label^="Pending"][aria-label*="${shown}"]`).count()) { out.push(x.name + ': already pending'); continue; }
          const invite = `[aria-label="Invite ${shown} to connect"]`;
          let btn = main.locator(invite).first();
          if (!(await btn.count())) {
            const more = main.getByRole('button', { name: /^More/ }).first();
            if (await more.count()) { await more.click(); await wait(1200); }
            btn = p.locator(`${invite}, [role=menu]:visible [aria-label="Invite ${shown} to connect"]`).first();
          }
          if (!(await btn.count())) { out.push(x.name + ': no Connect (follow-only)'); continue; }
          await btn.click(); await wait(2500);
          const dlg = p.locator('[role=dialog]:visible').last();
          const dlgText = await dlg.innerText().catch(() => '');
          if (/(invit|to)/i.test(dlgText) && /[A-Z][a-z]+ [A-Z][a-z]+/.test(dlgText) && !dlgText.toLowerCase().includes(got[0])) { await p.keyboard.press('Escape'); out.push(x.name + ': SKIPPED - invite dialog is for someone else'); continue; }
          const addNote = dlg.getByRole('button', { name: /Add a note/i });
          let how = 'no note';
          if (await addNote.count() && x.note) {
            await addNote.click(); await wait(1200);
            const ta = p.locator('[role=dialog]:visible textarea').first();
            const max = +(await ta.getAttribute('maxlength')) || 200;
            await ta.fill(x.note.slice(0, max)); how = 'note';
            await wait(700);
            await p.locator('[role=dialog]:visible').getByRole('button', { name: /^Send/ }).first().click();
          } else {
            await dlg.getByRole('button', { name: /Send without a note|^Send$/i }).first().click();
          }
          await wait(3000);
          fs.appendFileSync(`${ROOT}/outreach/linkedin-outreach.csv`, [today(), x.name, x.url, x.role, x.company, x.why, x.job, 'pending', `${today()} request sent (${how})`, 'message when accepted'].map(csvq).join(',') + '\n');
          out.push(x.name + ': sent (' + how + ')');
        } catch (e) { out.push(x.name + ': ERR ' + String(e).slice(0, 80)); }
      }
      return out;
    },

    // Newest code in Gmail from a sender (search query), e.g. H.otp(page, 'from:ibmacct@iam.ibm.com')
    async otp(p, q, re = /\b(\d{4,8})\b/) {
      const g = await p.context().newPage();
      await g.goto('https://mail.google.com/mail/u/0/#search/' + encodeURIComponent(q + ' newer_than:1h'));
      await wait(8000);
      const row = g.locator('tr.zA').first();
      if (!(await row.count())) { await g.close(); return 'no email yet'; }
      await row.click(); await wait(4000);
      const body = await g.locator('.a3s').last().innerText().catch(() => '');
      await g.close();
      return (body.match(re) || [])[1] || 'code not found: ' + body.slice(0, 120);
    },

    // Fill a Greenhouse job-boards form. cfg: {url, resume, answers: [[labelRegex, value], ...]}
    // Standard contact fields are filled automatically; returns any required field still empty.
    async greenhouse(p, cfg) {
      await p.goto(cfg.url); await wait(6000);
      const set = async (sel, v) => { const l = p.locator(sel); if (await l.count()) await l.first().fill(v); };
      const pick = async (loc, typed, re) => {
        await loc.click(); await p.keyboard.press('Control+A'); await p.keyboard.press('Backspace');
        if (typed) await loc.pressSequentially(typed, { delay: 50 });
        await wait(1500);
        const opts = p.locator('[role=option]:visible');
        const texts = (await opts.allInnerTexts()).map(t => t.trim());
        const i = texts.findIndex(t => re.test(t));
        if (i >= 0) { await opts.nth(i).click(); await wait(400); return texts[i]; }
        await p.keyboard.press('Escape'); return null;
      };
      await set('#first_name', P.firstName); await set('#last_name', P.lastName); await set('#email', P.email);
      if (await p.locator('#country').count()) await pick(p.locator('#country'), P.country, new RegExp('^' + P.country + '\\b(?!.*Ocean)'));
      await set('#phone', P.phone);
      if (await p.locator('#candidate-location').count()) await pick(p.locator('#candidate-location'), P.city, new RegExp(P.cityRe || P.city, 'i'));
      if (cfg.resume) await p.locator('#resume').setInputFiles(cfg.resume);
      if (await p.locator('#school--0').count()) { if (!(await pick(p.locator('#school--0'), P.schoolSearch || P.school, new RegExp(P.schoolSearch || P.school, 'i')))) await pick(p.locator('#school--0'), 'Other', /^Other$/); }
      if (await p.locator('#degree--0').count()) await pick(p.locator('#degree--0'), P.degreeLevel || 'Bachelor', new RegExp(P.degreeLevel || 'bachelor', 'i'));
      if (await p.locator('#discipline--0').count()) await pick(p.locator('#discipline--0'), P.discipline.split(' ')[0], new RegExp(P.discipline, 'i'));
      const results = [];
      const inputs = await p.evaluate(() => [...document.querySelectorAll('input, textarea')].filter(e => e.offsetParent && e.type !== 'hidden' && e.type !== 'file' && e.id).map(e => ({ id: e.id, label: (e.labels && e.labels[0] ? e.labels[0].innerText : '').replace(/\s+/g, ' ').trim(), combo: e.getAttribute('role') === 'combobox', req: e.getAttribute('aria-required') === 'true' || e.required })));
      for (const [reSrc, val] of cfg.answers || []) {
        const re = new RegExp(reSrc, 'i');
        const f = inputs.find(i => re.test(i.label));
        if (!f) { results.push('no field: ' + reSrc); continue; }
        const loc = p.locator(`[id="${f.id}"]`);
        if (f.combo) results.push(f.label.slice(0, 40) + ' => ' + (await pick(loc, val === '*' ? '' : val, val === '*' ? /./ : new RegExp('^' + val, 'i')) || 'MISS'));
        else { await loc.fill(val); results.push(f.label.slice(0, 40) + ' => ' + val.slice(0, 30)); }
      }
      const empty = await p.evaluate(() => [...document.querySelectorAll('input, textarea')].filter(e => e.offsetParent && (e.getAttribute('aria-required') === 'true' || e.required) && e.type !== 'file').filter(e => { if (e.value) return false; let c = e; for (let i = 0; i < 3; i++) c = c.parentElement; return /Select\.\.\./.test(c.innerText) || !e.getAttribute('role'); }).map(e => (e.labels && e.labels[0] ? e.labels[0].innerText : e.id).replace(/\s+/g, ' ').slice(0, 70)));
      return { results, emptyRequired: empty };
    },

    async submitGreenhouse(p) {
      await p.getByRole('button', { name: /submit application/i }).first().click();
      await wait(9000);
      if (/security code/i.test(await p.locator('body').innerText())) {
        await wait(8000);
        const code = require('child_process').execSync('node ' + __dirname + '/otp.js greenhouse 3').toString().trim().split(/\s+/).pop();
        const boxes = p.locator('input[id^="security-input"]');
        if (await boxes.count()) { await boxes.first().click(); await p.keyboard.type(code, { delay: 120 }); }
        await wait(1000);
        await p.getByRole('button', { name: /submit application/i }).first().click();
        await wait(9000);
      }
      return p.url().includes('confirmation') ? 'SUBMITTED' : (await p.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 300);
    },

    logApplication(company, role, via, resume, url, status = 'submitted') {
      fs.appendFileSync(`${ROOT}/outreach/applications-log.csv`, [today(), 'LinkedIn', company, role, via, resume, status, url].map(csvq).join(',') + '\n');
      return 'logged';
    },
  };
  const [cmd, argJson] = process.argv.slice(2);
  const args = argJson ? JSON.parse(argJson) : {};
  const ctx = await chromium.launchPersistentContext((process.env.BOT_PROFILE || require('path').join(ROOT, 'browser-profile')), { channel: 'chrome', headless: false, viewport: null });
  const page = ctx.pages()[0] || await ctx.newPage();
  let res;
  try {
    if (cmd === 'jd') res = await H.jd(page, args.id);
    else if (cmd === 'people') res = await H.people(page, args.query, args.company, args.max);
    else if (cmd === 'connect') res = await H.connect(page, args.people);
    else if (cmd === 'otp') res = await H.otp(page, args.q);
    else if (cmd === 'greenhouse') { res = await H.greenhouse(page, args); if (args.submit && !res.emptyRequired.length) res.submit = await H.submitGreenhouse(page); }
    else if (cmd === 'login') {
      // Opens each site so the user can sign in once; the profile keeps the sessions.
      const urls = args.urls || ['https://www.linkedin.com/login', 'https://mail.google.com/'];
      await page.goto(urls[0]);
      for (const u of urls.slice(1)) await (await ctx.newPage()).goto(u);
      await page.waitForTimeout((args.minutes || 5) * 60000);
      res = 'login window closed';
    }
    else res = 'unknown command';
  } catch (e) { res = 'ERR ' + String(e).slice(0, 200); }
  console.log(JSON.stringify(res));
  await ctx.close();
})();
