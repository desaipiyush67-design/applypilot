// Render a resume PDF: node make-resume.js <overrides.json | -> <out.pdf>
// The overrides file can replace "summary", reorder "skills" / "projects", or reorder each job's "bullets"
// (by index). Content always comes from base.json, so tailoring only re-emphasises real experience.
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');

const base = JSON.parse(fs.readFileSync(path.join(__dirname, 'base.json'), 'utf8'));
const [overPath, outPath] = process.argv.slice(2);
const o = overPath && overPath !== '-' ? JSON.parse(fs.readFileSync(overPath, 'utf8')) : {};

const pick = (list, order) => (order ? order.map(i => list[i]) : list);
const r = {
  ...base,
  summary: o.summary || base.summary,
  skills: pick(base.skills, o.skillOrder).map(s => { const ex = ((base.skillsExtra || {})[s[0]] || []).filter(x => (o.extraSkills || []).includes(x)); if (!ex.length) return s; const [main, ...rest] = s[1].split('   |   '); return [s[0], [main + ', ' + ex.join(', '), ...rest].join('   |   ')]; }).map(s => (/self-study/i.test(s[0]) && typeof o.selfStudy === 'string' ? [s[0], o.selfStudy] : s)).filter(s => s[1]),
  projects: pick(base.projects, o.projectOrder),
  experience: base.experience.map((e, i) => ({ ...e, bullets: pick(e.bullets, o.bulletOrder && o.bulletOrder[i]) })),
};
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

const html = `<!doctype html><html><head><meta charset="utf-8"><style>
  body { font-family: "Times New Roman", Times, serif; font-size: 11pt; color: #111; margin: 0; }
  h1 { text-align: center; font-size: 18pt; margin: 0 0 2px; }
  .contact { text-align: center; white-space: nowrap; font-size: 9pt; color: #444; margin-bottom: 8px; }
  h2 { font-size: 13pt; border-bottom: 1.5px solid #1f3864; margin: 13px 0 5px; padding-bottom: 1px; }
  ul { margin: 3px 0 5px 16px; padding: 0; } li { margin: 2.5px 0; }
  .row { display: flex; justify-content: space-between; font-weight: bold; margin-top: 4px; }
  p { margin: 2px 0; }
</style></head><body>
<h1>${esc(r.name)}</h1><div class="contact">${esc(r.contact)}</div>
<h2>PROFESSIONAL SUMMARY</h2><p>${esc(r.summary)}</p>
<h2>TECHNICAL SKILLS</h2><ul>${r.skills.map(([k, v]) => `<li><b>${esc(k)}:</b> ${esc(v)}</li>`).join('')}</ul>
<h2>PROFESSIONAL EXPERIENCE</h2>${r.experience.map(e => `<div class="row"><span>${esc(e.title)} – ${esc(e.org)}</span><span>${esc(e.dates)}</span></div><ul>${e.bullets.map(b => `<li>${esc(b)}</li>`).join('')}</ul>`).join('')}
<h2>PROJECTS</h2><ul>${r.projects.map(([k, v]) => `<li><b>${esc(k)}.</b> ${esc(v)}</li>`).join('')}</ul>
<h2>EDUCATION</h2><div class="row"><span>${esc(r.education[0])}</span><span>${esc(r.education[2])}</span></div><p><i>${esc(r.education[1])}</i></p>
</body></html>`;

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  // A4 minus margins, in CSS px (96 dpi): width 210-28 mm, height 297-24 mm. Lay out at that width, then pick the
  // most relaxed spacing that still fits one page, so the page is filled evenly without empty space at the bottom
  //.
  const W = Math.floor((210 - 28) / 25.4 * 96), H = Math.floor((297 - 24) / 25.4 * 96) - 6;
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  await page.setContent(html);
  await page.emulateMedia({ media: 'print' });
  const fits = lh => page.evaluate(([lh, H]) => {
    document.body.style.lineHeight = String(lh);
    const gap = Math.max(0, (lh - 1.15) * 20);            // section and bullet gaps grow with the line height
    document.querySelectorAll('h2').forEach(h => { h.style.marginTop = (9 + gap) + 'px'; h.style.marginBottom = (4 + gap / 3) + 'px'; });
    document.querySelectorAll('li').forEach(li => { li.style.margin = (1 + gap / 6) + 'px 0'; });
    return document.body.scrollHeight <= H;
  }, [lh, H]);
  let lh = 1.5;
  while (lh > 1.1 && !(await fits(lh))) lh = Math.round((lh - 0.02) * 100) / 100;
  await page.pdf({ path: outPath || 'resume.pdf', format: 'A4', margin: { top: '12mm', bottom: '12mm', left: '14mm', right: '14mm' } });
  await browser.close();
  console.log('Wrote', outPath || 'resume.pdf');
})();
