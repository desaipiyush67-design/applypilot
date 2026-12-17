// Load once per MCP session (browser_run_code_unsafe filename=outreach/mcp-easyapply.js),
// then: async page => page.context().EA(page, '<linkedin job id>')
// Answers only from your profile (config/profile.json, baked in by `npm run setup`); stops (does not submit) on any question it can't answer.
async (page) => {
  const P = __PROFILE__;
  const RES = '__ROOT__/resume/out/' + P.resumeFile;
  const ans = (label) => {
    const l = label.toLowerCase();
    if (/sponsor/.test(l)) return 'No';
    if (/expect|ectc|e-ctc/.test(l)) return String(P.expectedCtc);
    if (/current|ctc|salary|compensation/.test(l)) return String(P.currentCtc);
    if (/notice/.test(l)) return String(P.noticeDays);
    if (/authori[sz]ed|legally|eligible to work|relocat|comfortable|willing|commut|on-?site|hybrid|consent|agree|background check|bachelor|degree/.test(l)) return 'Yes';
    if (/year|experience/.test(l)) {
      // "years with/in/of <skill>": only answer for skills you have used at work (P.workSkills); unknown skill -> stop (never a dishonest answer)
      const m = l.match(/(?:with|in|using|of)\s+(.+?)\??$/);
      const skill = m ? m[1].replace(/work experience|experience|professional|total|overall|relevant|do you have|years?/g, '').trim() : '';
      if (!skill || /^(it|the industry|software|industry|work)$/.test(skill)) return String(P.experienceYears);
      if (new RegExp(P.workSkills, 'i').test(skill)) return String(P.experienceYears);
      return null;
    }
    if (/phone|mobile/.test(l)) return P.phone;
    if (/city|location/.test(l)) return P.city;
    if (/linkedin/.test(l)) return P.linkedin;
    if (/github|portfolio|website/.test(l)) return P.github;
    return null;
  };
  page.context().EA = async (p, id, resPath) => { const RESF = resPath || RES;
    if (id !== 'CONT') {
    await p.goto(`https://www.linkedin.com/jobs/view/${id}/`);
    await p.waitForTimeout(6000);
    const start = p.locator('[aria-label*="Easy Apply"]:visible, button:visible:has-text("Easy Apply")').first();
    if (!(await start.count())) return { stopped: 'no Easy Apply button' };
    await start.click(); await p.waitForTimeout(3500);
    }
    const qa = [];
    for (let step = 0; step < 10; step++) {
      const dlg = p.locator('dialog[open]').last();
      const base = RESF.split('/').pop().replace('.pdf','');
      if (await dlg.locator('input[type=radio][aria-label$=".pdf"]').count()) {
        const chk = async () => (await dlg.locator('input[type=radio]:checked').first().getAttribute('aria-label').catch(() => '')) || '';
        if (!(await chk()).includes(base)) {
          const ex = dlg.locator(`input[type=radio][aria-label*="${base}.pdf"]`);
          if (!resPath && await ex.count()) { await ex.first().check({ force: true }).catch(() => {}); }
          else { const [fc] = await Promise.all([p.waitForEvent('filechooser', { timeout: 8000 }), dlg.getByRole('button', { name: /Upload resume/i }).click()]); await fc.setFiles(RESF); await p.waitForTimeout(4000); }
          if (!(await chk()).includes(base)) return { stopped: 'tailored resume not selected: ' + (await chk()), qa };
        }
        qa.push('resume=' + (await chk()));
      }
      { const groups = await dlg.evaluate(el => { const g = {}; el.querySelectorAll('input[type=radio]').forEach(r => { const q = r.getAttribute('aria-label') || ''; if (/\.pdf$/i.test(q)) return; (g[r.name] = g[r.name] || { q, opts: [], any: false }); g[r.name].opts.push((() => { let n = r; for (let k = 0; k < 4 && n; k++) { n = n.parentElement; if (n && n.innerText && n.innerText.trim() && n.querySelectorAll('input[type=radio]').length === 1) return n.innerText.trim(); } return ''; })()); if (r.checked) g[r.name].any = true; }); return Object.entries(g).map(([n, v]) => ({ n, ...v })); });
        for (const g of groups) { if (g.any) continue; const a = ans(g.q); if (a === null) { qa.push('UNANSWERED: ' + g.q + ' [' + g.opts.join('/') + ']'); continue; } const idx = g.opts.findIndex(o => o.toLowerCase().startsWith(a.toLowerCase())); if (idx < 0) { qa.push('UNANSWERED: ' + g.q + ' [' + g.opts.join('/') + ']'); continue; } await dlg.locator(`input[type=radio][name="${g.n}"]`).nth(idx).check({ force: true }); qa.push(g.q.slice(0, 50) + '=' + g.opts[idx]); } }
      const fields = await dlg.evaluate(el => [...el.querySelectorAll('input:not([type=file]):not([type=hidden]):not([type=radio]):not([type=checkbox]), select, textarea')].filter(e => e.offsetParent).map((e, i) => { e.setAttribute('data-q', String(i)); const lab = e.tagName === 'FIELDSET' ? (e.querySelector('legend') || e).innerText : ((e.labels && e.labels[0]) ? e.labels[0].innerText : e.getAttribute('aria-label') || ''); return { i, tag: e.tagName, label: lab.replace(/\s+/g, ' ').trim().slice(0, 120), val: e.tagName === 'SELECT' ? (e.options[e.selectedIndex] || {}).text : (e.tagName === 'FIELDSET' ? ([...e.querySelectorAll('input')].some(x => x.checked) ? 'set' : '') : e.value) }; }));
      for (const f of fields) {
        if (f.val && !/select an option/i.test(f.val)) continue;
        const a = ans(f.label);
        if (a === null) { qa.push('UNANSWERED: ' + f.label); continue; }
        const loc = dlg.locator(`[data-q="${f.i}"]`);
        if (f.tag === 'SELECT') { const opts = await loc.locator('option').allInnerTexts(); const o = opts.find(x => x.trim().toLowerCase().startsWith(a.toLowerCase())); if (o) { await loc.selectOption({ label: o }); qa.push(f.label.slice(0, 50) + '=' + o.trim()); } else qa.push('UNANSWERED: ' + f.label + ' [' + opts.join('/') + ']'); }
        else if (f.tag === 'FIELDSET') { const r = loc.locator('label').filter({ hasText: new RegExp('^\\s*' + a, 'i') }).first(); if (await r.count()) { await r.click(); qa.push(f.label.slice(0, 50) + '=' + a); } else qa.push('UNANSWERED: ' + f.label); }
        else { await loc.fill(a); qa.push(f.label.slice(0, 50) + '=' + a); }
      }
      if (qa.some(x => x.startsWith('UNANSWERED'))) return { stopped: 'needs answers (not submitted)', qa };
      const next = dlg.getByRole('button', { name: /^(Submit application|Review|Next|Continue)/i }).first();
      const name = (await next.innerText().catch(() => '')).trim();
      if (!name) return { stopped: 'no next button', qa };
      await next.click(); await p.waitForTimeout(3000);
      if (/Submit/i.test(name)) { await p.keyboard.press('Escape').catch(() => {}); return { submitted: true, qa }; }
      const err = await p.locator('dialog[open] [role=alert], dialog[open] .artdeco-inline-feedback--error').allInnerTexts();
      if (err.length) return { stopped: 'validation (not submitted)', err, qa };
    }
    return { stopped: 'too many steps (not submitted)', qa };
  };
  return 'EA loaded';
}
