// Finds cold-mail bounces / auto-replies in Gmail and records them so cold-mail.js never mails that address again.
// node bounces.js [days=60]  -> prints {bounced:[...], autoReplies:[...]} and appends new ones to bounced.csv / replies-log via HANDOFF
// bounced.csv columns: date,email,company,kind,reason  (kind: bounce = address dead; auto = auto-reply e.g. "mailbox not monitored")
const { ImapFlow } = require('imapflow');
const fs = require('fs');
const path = require('path');

const DIR = __dirname, ND = path.join(DIR, '..');
const OUT = path.join(DIR, 'bounced.csv');
const days = +process.argv[2] || 60;
const esc = s => '"' + String(s || '').replace(/"/g, '""') + '"';

// sent-log: date,company,to,role,status -> map address -> company
const sent = new Map();
for (const l of fs.readFileSync(path.join(DIR, 'sent-log.csv'), 'utf8').split('\n').slice(1)) {
  const m = l.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/); if (!m) continue;
  const co = (l.split(',')[1] || '').replace(/"/g, '');
  sent.set(m[0].toLowerCase(), co);
}

const BOUNCE_FROM = /mailer-daemon|postmaster|mail delivery (subsystem|system)/i;
const BOUNCE_SUBJ = /delivery status notification|undeliver|delivery (has )?failed|returned mail|failure notice|address not found|message not delivered|could not be delivered/i;
const AUTO_SUBJ = /auto(matic)?[- ]?reply|out of (the )?office|autoreply|not monitored|no longer (in use|monitored|active)|do not reply|unattended mailbox|thank you for (your )?(email|mail|writing)/i;

(async () => {
  if (!fs.existsSync(OUT)) fs.writeFileSync(OUT, 'date,email,company,kind,reason\n');
  const known = new Set(fs.readFileSync(OUT, 'utf8').split('\n').slice(1).map(l => (l.split(',')[1] || '').replace(/"/g, '').toLowerCase()).filter(Boolean));
  const pass = fs.readFileSync(path.join(ND, 'secrets', 'gmail-app-password.txt'), 'utf8').replace(/\s+/g, '');
  const c = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user: require('../config').email, pass }, logger: false });
  await c.connect();
  const lock = await c.getMailboxLock('INBOX');
  const found = [];
  try {
    const since = new Date(); since.setDate(since.getDate() - days);
    for await (const m of c.fetch({ since }, { envelope: true, source: { start: 0, maxLength: 20000 } })) {
      const f = (m.envelope.from && m.envelope.from[0]) || {};
      const subj = m.envelope.subject || '';
      const from = `${f.name || ''} ${f.address || ''}`;
      const isBounce = BOUNCE_FROM.test(from) || BOUNCE_SUBJ.test(subj);
      const fromAddr = (f.address || '').toLowerCase();
      const isAuto = !isBounce && sent.has(fromAddr) && AUTO_SUBJ.test(subj);
      if (!isBounce && !isAuto) continue;
      const raw = m.source ? m.source.toString() : '';
      let email = '';
      if (isBounce) {
        const h = raw.match(/X-Failed-Recipients:\s*([^\s,;]+)/i) || raw.match(/Final-Recipient:\s*rfc822;\s*([^\s;]+)/i) || raw.match(/(?:wasn't delivered to|delivered to the following|could not be delivered to|Original-Recipient:\s*rfc822;)\s*<?([\w.+-]+@[\w-]+(?:\.[\w-]+)+)/i);
        email = h ? h[1].toLowerCase().replace(/[<>]/g, '') : '';
        if (!email) { const any = [...raw.matchAll(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g)].map(x => x[0].toLowerCase()).find(a => sent.has(a)); email = any || ''; }
        if (!sent.has(email)) continue; // only bounces of our cold mails
      } else email = fromAddr;
      const reason = (raw.match(/(?:Status:\s*[45]\.\d\.\d[^\n]*|550[^\n]{0,120}|Address not found[^\n]{0,100}|The email account that you tried to reach[^\n]{0,120})/i) || [subj])[0].replace(/\s+/g, ' ').slice(0, 160);
      found.push({ email, company: sent.get(email) || '', kind: isBounce ? (/(^|\s)4\.\d\.\d|\b4[25]\d\b/.test(reason) ? "soft" : "bounce") : "auto", reason });
    }
  } finally { lock.release(); await c.logout(); }
  const today = new Date().toISOString().slice(0, 10);
  const fresh = [];
  for (const x of found) if (x.email && !known.has(x.email)) { known.add(x.email); fresh.push(x); fs.appendFileSync(OUT, [today, x.email, x.company, x.kind, x.reason].map(esc).join(',') + '\n'); }
  console.log(JSON.stringify({ scanned_days: days, new: fresh.length, bounced: fresh.filter(x => x.kind === 'bounce').map(x => x.company + ' <' + x.email + '>'), autoReplies: fresh.filter(x => x.kind === 'auto').map(x => x.company + ' <' + x.email + '>') }));
})().catch(e => { console.error(e.message); process.exit(1); });
