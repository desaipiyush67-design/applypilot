// Daily watcher for career sites the API scanner can't read (Workday, Avature, Kula, Darwinbox, GS...).
// node fast/watch.js [--all]  -> prints NEW India entry-level tech postings since last run; --all = ignore the seen list.
// Sites: fast/watch.json. Seen ids: fast/watch-seen.json. New hits also appended to fast/watch-new.csv.
const { chromium } = require('../node_modules/playwright-core');
const fs = require('fs');
const path = require('path');
const DIR = __dirname;
const cfg = JSON.parse(fs.readFileSync(path.join(DIR, 'watch.json'), 'utf8'));
const SEEN_F = path.join(DIR, 'watch-seen.json');
const seen = fs.existsSync(SEEN_F) ? JSON.parse(fs.readFileSync(SEEN_F, 'utf8')) : {};
const ALL = process.argv.includes('--all');

const INDIA = /india|bengaluru|bangalore|hyderabad|chennai|mumbai|pune|mangaluru|mangalore|remote/i;
const SENIOR = /\b(senior|sr\.?|lead|principal|staff|manager|director|head|architect|vp|vice president|avp|expert|specialist ii|engineer (ii|iii|iv|3|4)|sde ?(ii|iii|2|3)|associate director|advanced)\b/i;
const LEVEL2 = /\b(2|3|4|ii|iii|iv)\s*$/i; // "Engineer 2", "SDET 3" = not entry level
const NONTECH = /\b(sales|account (manager|executive)|business development|bdr|sdr|recruit|talent|hr\b|payroll|finance|accounting|legal|marketing|operations|admin|procurement|facility|maintenance|technician|driver|store|retail|warehouse|distribution center|proof ?reading|executive assistant|tax|compliance|lending|underwriting|wealth|payable|receivable|settlement|middle office|credit|valuation|controllers?|audit|gst|client relationship|training|scrum master)\b/i;
const TECH = /engineer|developer|sde|software|data|\bai\b|\bml\b|machine learning|\bqa\b|test|automation|devops|cloud|sre|cyber|full ?stack|backend|frontend|python|java|\.net|technology analyst|trainee|graduate|apprentice/i;

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 950 } });
  const page = await ctx.newPage();
  const hits = [];
  for (const s of cfg.sites) {
    let rows = [];
    try {
      await page.goto(s.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForSelector(s.link, { timeout: 25000 }).catch(() => {});
      await page.waitForTimeout(2500);
      rows = await page.evaluate(sel => [...document.querySelectorAll(sel)].map(a => {
        const box = a.closest('li, tr, article, [role=listitem]') || a.parentElement?.parentElement || a;
        let title = a.innerText.trim().replace(/\s+/g, ' ');
        if (!title || /^(apply|view|details|learn more)/i.test(title)) title = decodeURIComponent(a.pathname.split('/').filter(Boolean).pop() || '').replace(/^\d+-/, '').replace(/[-_]+/g, ' ');
        return { title, href: a.href, ctx: (box.innerText || '').replace(/\s+/g, ' ').slice(0, 300) };
      }).filter(r => r.title && /^https?:/.test(r.href)), s.link);
    } catch (e) { console.log(`! ${s.name}: ${e.message.slice(0, 80)}`); continue; }
    const known = new Set(seen[s.name] || []);
    let fresh = 0;
    for (const r of rows) {
      const id = r.href.split('?')[0];
      const isNew = !known.has(id);
      known.add(id);
      if (!isNew && !ALL) continue;
      fresh++;
      const text = r.title + ' ' + r.ctx;
      if (SENIOR.test(r.title) || LEVEL2.test(r.title) || NONTECH.test(r.title) || !TECH.test(r.title)) continue;
      if (!INDIA.test(text) && !/harman|deloitte usi|cashfree|zepto|goldman/i.test(s.name)) continue;
      const exp = (r.ctx.match(/\d+\s*[-–]\s*\d+\s*(years|yrs|y)\b|\d+Y\s*-\s*\d+Y|\d+\+?\s*years?/i) || [''])[0];
      hits.push({ site: s.name, title: r.title, exp, url: id, where: (r.ctx.match(INDIA) || [''])[0] });
    }
    seen[s.name] = [...known];
    console.log(`${s.name}: ${rows.length} listed, ${fresh} new`);
  }
  await browser.close();
  fs.writeFileSync(SEEN_F, JSON.stringify(seen));
  const today = new Date().toISOString().slice(0, 10);
  const out = path.join(DIR, 'watch-new.csv');
  if (!fs.existsSync(out)) fs.writeFileSync(out, 'date,site,title,exp,url\n');
  for (const h of hits) fs.appendFileSync(out, `${today},"${h.site}","${h.title.replace(/"/g, "'")}","${h.exp}",${h.url}\n`);
  console.log(`\nNEW entry-level tech postings: ${hits.length}`);
  for (const h of hits) console.log(`- [${h.site}] ${h.title} ${h.exp ? '(' + h.exp + ')' : ''} ${h.url}`);
})();
