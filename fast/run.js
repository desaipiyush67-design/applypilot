// Whole fast pipeline: scan -> apply top N sequentially (20-40 s gap) -> summary table.
// node fast/run.js [--days 3] [--n 10] [--dry]
const { execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const N = +opt('--n', 10), DAYS = opt('--days', '3'), DRY = argv.includes('--dry');
const node = (f, a) => execFileSync('node', [path.join(__dirname, f), ...a], { timeout: 15 * 60000 }).toString().trim().split('\n').filter(l => l.startsWith('{') || l.startsWith('scan')).pop();

(async () => {
  console.log(node('scan.js', ['--days', DAYS]));
  const Q = JSON.parse(fs.readFileSync(path.join(__dirname, 'queue.json'), 'utf8'));
  const rows = [];
  for (let i = 0; i < Math.min(N, Q.length); i++) {
    let r;
    try { r = JSON.parse(node('apply.js', [String(i), ...(DRY ? ['--dry'] : [])])); }
    catch (e) { r = { status: 'pending', reason: 'apply crashed: ' + String(e.message).split('\n')[0].slice(0, 60), company: Q[i].company, title: Q[i].title }; }
    rows.push(r);
    console.log(`${i + 1}/${Math.min(N, Q.length)} ${r.status} ${r.company} | ${r.title} | ${r.reason}`);
    if (i < Math.min(N, Q.length) - 1 && !/skipped/.test(r.status)) await new Promise(s => setTimeout(s, 20000 + Math.random() * 20000));
  }
  const pad = (s, n) => String(s || '').slice(0, n).padEnd(n);
  console.log('\n' + pad('status', 14) + pad('company', 22) + pad('title', 40) + 'reason');
  for (const r of rows) console.log(pad(r.status, 14) + pad(r.company, 22) + pad(r.title, 40) + String(r.reason || '').slice(0, 70));
  const c = s => rows.filter(r => r.status.endsWith(s)).length;
  console.log(`\ntotal ${rows.length}: submitted ${c('submitted')}, ready ${c('ready')}, pending ${c('pending')}, skipped ${c('skipped')}`);
  process.exit(0);
})();
