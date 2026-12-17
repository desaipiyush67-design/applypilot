// Rule-based inbox logger: node inbox.js [days=2]
// Reads JOB-related Gmail (IMAP, App Password; never personal mail), classifies each by fixed rules,
// matches the company to applications-log.csv, and APPENDS new ones to replies-log.csv (dedup by Message-ID).
// Prints one JSON line: {new, byType, actionNeeded:[...]}
const { ImapFlow } = require('imapflow');
const fs = require('fs');
const path = require('path');

const ND = path.join(__dirname, '..');
const LOG = path.join(ND, 'replies-log.csv');
const HEAD = 'logged_at,received,channel,from,company,type,action_needed,subject,snippet,matched_application,status,id\n';
const days = Number(process.argv.find(a => /^\d+$/.test(a)) || 2);

const JOB = /job|application|applied|apply|hiring|hire|interview|recruit|career|talent|offer|assessment|assignment|screening|candidate|position|role|opening|resume|cv\b|greenhouse|lever|ashby|workday|smartrecruiters|successfactors|wellfound|naukri|linkedin|indeed|instahyre|cutshort|uplers|hr\b|people team|take-home|shortlist|selected|reject|regret|moving forward|re:/i;
const NOT_JOB = /bank|upi|payment|invoice|order (shipped|delivered)|credit card|statement|amazon\.in|flipkart|swiggy order|zomato order|netflix|spotify|electricity|insurance premium/i;

// Order matters: first match wins.
const RULES = [
  ['otp', /\b(otp|verification code|one[- ]time (pass)?code|verify your email|security code)\b/i, 'no'],
  ['scam', /registration fee|pay .*(fee|deposit)|security deposit|telegram|whatsapp only|work from home earn|part[- ]time earn/i, 'no'],
  ['offer', /\boffer letter\b|pleased to offer|offer of employment/i, 'YES - tell user now'],
  ['confirmation', /thank(s| you) for (applying|your (application|interest))|application (received|submitted|confirmation)|we('ve| have) received your application|successfully applied/i, 'no - confirms submit'],
  ['alert', /job alert|jobs? (for|matching) you|recommended jobs|new jobs|similar jobs|digest|newsletter|is hiring|apply now|top picks/i, 'no'],
  ['rejection', /unfortunately|regret|not (be )?moving forward|other candidates|not (been )?selected|position (has been )?filled|decided to (pursue|proceed with) other/i, 'no - mark application rejected'],
  ['shortlist', /shortlisted|you('ve| have) been shortlisted|moved (you )?to the next (round|stage)/i, 'YES - tell user now'],
  ['interview', /interview|schedule (a )?(call|chat|meeting)|calendly|availability|slot|meet with|discussion with|next round|round [0-9]/i, 'YES - reply/confirm + tell user'],
  ['assessment', /assessment|assignment|take[- ]home|coding (test|challenge)|hackerrank|hackerearth|codility|testgorilla|imocha|mettl|case study|video (interview|response)/i, 'YES - deadline, tell user'],
  ['human-reply', /^re:|^fwd?:|replied|following up|regarding your (application|mail|email)/i, 'YES - read thread (check Sent first) and answer'],
];

const esc = v => '"' + String(v == null ? '' : v).replace(/"/g, '""').replace(/[\r\n]+/g, ' ') + '"';
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

function companies() {
  const f = path.join(__dirname, 'applications-log.csv');
  if (!fs.existsSync(f)) return [];
  const out = new Map();
  for (const l of fs.readFileSync(f, 'utf8').split('\n').slice(1)) {
    const c = l.match(/("([^"]|"")*"|[^,]*)/g).filter((x, i) => i % 2 === 0).map(x => x.replace(/^"|"$/g, ''));
    if (c[2] && norm(c[2]).length > 2) out.set(norm(c[2]), c[2] + ' | ' + (c[3] || ''));
  }
  return [...out];
}

(async () => {
  if (!fs.existsSync(LOG)) fs.writeFileSync(LOG, HEAD);
  const seen = new Set(fs.readFileSync(LOG, 'utf8').split('\n').map(l => (l.match(/"([^"]*)"\s*$/) || [])[1]).filter(Boolean));
  const apps = companies();
  const pass = fs.readFileSync(path.join(ND, 'secrets', 'gmail-app-password.txt'), 'utf8').replace(/\s+/g, '');
  const c = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user: require('../config').email, pass }, logger: false });
  await c.connect();
  const lock = await c.getMailboxLock('INBOX');
  const rows = [], byType = {}, action = [];
  try {
    const since = new Date(); since.setDate(since.getDate() - (days - 1)); since.setHours(0, 0, 0, 0);
    const hits = [];
    for await (const m of c.fetch({ since }, { envelope: true, uid: true, source: { start: 0, maxLength: 12000 } })) {
      const f = (m.envelope.from && m.envelope.from[0]) || {};
      const line = `${f.name || ''} <${f.address || ''}> | ${m.envelope.subject || ''}`;
      const id = m.envelope.messageId || ('uid' + m.uid);
      if (!JOB.test(line) || NOT_JOB.test(line) || seen.has(id)) continue;
      hits.push({ m, f, id, raw: m.source ? m.source.toString() : '' });
    }
    for (const { m, f, id, raw } of hits) {
      let snippet = '';
      const body = raw.split(/\r?\n\r?\n/).slice(1).join(' ');
      snippet = body.replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/=\r?\n/g, '').replace(/=[0-9A-F]{2}/g, ' ').replace(/Content-[A-Za-z-]+:[^\n]*/g, ' ').replace(/--[-_=A-Za-z0-9.]{8,}/g, ' ').replace(/\s+/g, ' ').slice(0, 600);
      const subj = m.envelope.subject || '';
      const text = subj + ' ' + snippet;
      let type = 'other', act = 'check';
      for (const [t, re, a] of RULES) if (re.test(t === 'human-reply' ? subj : text)) { type = t; act = a; break; }
      const hay = norm(f.name + f.address + subj);
      const dom = norm((f.address || '').split('@')[1] || '').replace(/(com|in|io|ai|co|net|org)$/, '');
      const match = apps.find(([k]) => hay.includes(k) || (dom.length > 3 && k.includes(dom)));
      const company = match ? match[1].split(' | ')[0] : (f.name || '').replace(/ (team|careers|recruiting|talent).*/i, '');
      if (type === 'scam' || type === 'otp' || type === 'alert') act = 'no';
      rows.push([new Date().toISOString().slice(0, 16).replace('T', ' '), new Date(m.envelope.date).toISOString().slice(0, 16).replace('T', ' '), 'gmail', `${f.name || ''} <${f.address || ''}>`, company, type, act, subj, type === 'otp' ? '(code hidden)' : snippet.slice(0, 200), match ? match[1] : '', act.startsWith('YES') ? 'open' : 'logged', id].map(esc).join(','));
      byType[type] = (byType[type] || 0) + 1;
      if (act.startsWith('YES')) action.push(`${type}: ${company} - ${subj.slice(0, 70)}`);
    }
  } finally { lock.release(); await c.logout(); }
  if (rows.length) fs.appendFileSync(LOG, rows.join('\n') + '\n');
  console.log(JSON.stringify({ new: rows.length, byType, actionNeeded: action }));
})().catch(e => { console.log(JSON.stringify({ error: e.message })); process.exit(1); });
