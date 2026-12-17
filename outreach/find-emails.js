// Find emails a company publishes on its own website (home, careers, contact, about pages).
// Usage: node find-emails.js   -> reads startups.txt ("Name | domain | what they build"), writes companies.csv
const fs = require('fs');
const path = require('path');

const DIR = __dirname;
const IN = path.join(DIR, 'startups.txt');
const OUT = path.join(DIR, 'companies.csv');
const PATHS = ['', '/careers', '/career', '/jobs', '/join-us', '/contact', '/contact-us', '/about', '/about-us'];
const HIRING = /^(careers?|jobs?|hr|talent|hiring|recruit\w*|people|join|work|apply)/i;
const JUNK = /(\.png|\.jpg|\.jpeg|\.svg|\.webp|\.gif)$|sentry|wixpress|example\.|domain\.com|email\.com|yourcompany|u003e|@2x/i;

// Cloudflare hides emails as data-cfemail="hex"; decode them.
const decodeCf = hex => { const k = parseInt(hex.slice(0, 2), 16); let s = ''; for (let i = 2; i < hex.length; i += 2) s += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ k); return s; };

async function get(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(12000), redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130 Safari/537.36' } });
    return r.ok ? await r.text() : '';
  } catch { return ''; }
}

async function emailsFor(domain) {
  const found = new Set();
  for (const p of PATHS) {
    const html = await get(`https://${domain}${p}`);
    if (!html) continue;
    for (const m of html.matchAll(/data-cfemail="([0-9a-f]+)"/gi)) found.add(decodeCf(m[1]).toLowerCase());
    for (const m of html.matchAll(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)) found.add(m[0].toLowerCase());
  }
  // Keep only addresses on the company's own domain, so the result really is that company's published contact.
  const root = domain.replace(/^www\./, '').split('.')[0];
  return [...found].filter(e => !JUNK.test(e) && e.split('@')[1].includes(root));
}

(async () => {
  const rows = fs.readFileSync(IN, 'utf8').split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#')).map(l => l.split('|').map(s => s.trim()));
  const done = new Set(fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8').split('\n').slice(1).map(l => l.split(',')[1]) : []);
  if (!fs.existsSync(OUT)) fs.writeFileSync(OUT, 'company,domain,hiring_emails,other_emails,about,status\n');
  const q = s => `"${String(s || '').replace(/"/g, "'")}"`;
  for (const [name, domain, about] of rows) {
    if (!domain || done.has(domain)) continue;
    const all = await emailsFor(domain);
    const hiring = all.filter(e => HIRING.test(e.split('@')[0]));
    const other = all.filter(e => !hiring.includes(e));
    fs.appendFileSync(OUT, `${q(name)},${domain},${q(hiring.join(' '))},${q(other.join(' '))},${q(about)},${all.length ? 'pending' : 'no-public-email'}\n`);
    console.log(name.padEnd(28), hiring.join(' ') || '-', '|', other.join(' ') || '-');
  }
})();
