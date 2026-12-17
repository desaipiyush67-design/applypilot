// List JOB-RELATED Gmail messages only (never personal/banking/shopping): node jobmail.js [days=1] [--read <regex>]
// --read prints the text body of matching job mails (from/subject regex). IMAP + App Password, no browser.
const { ImapFlow } = require('imapflow');
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const days = Number(args.find(a => /^\d+$/.test(a)) || 1);
const ri = args.indexOf('--read');
const readRe = ri >= 0 ? new RegExp(args[ri + 1], 'i') : null;

const JOB = /job|application|applied|apply|hiring|hire|interview|recruit|career|talent|offer|assessment|assignment|screening|candidate|position|role|opening|resume|cv\b|greenhouse|lever|ashby|workday|smartrecruiters|successfactors|njoyn|brassring|wellfound|naukri|linkedin|indeed|instahyre|cutshort|uplers|hr\b|people team|take-home|shortlist|selected|reject|regret|moving forward/i;
const NOT_JOB = /bank|upi|payment|invoice|order (shipped|delivered)|otp for|credit card|statement|amazon\.in|flipkart|swiggy order|zomato order|netflix|spotify premium|electricity|insurance premium/i;

(async () => {
  const pass = fs.readFileSync(path.join(__dirname, '..', 'secrets', 'gmail-app-password.txt'), 'utf8').replace(/\s+/g, '');
  const c = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user: require('../config').email, pass }, logger: false });
  await c.connect();
  const lock = await c.getMailboxLock('INBOX');
  try {
    const since = new Date(); since.setDate(since.getDate() - (days - 1)); since.setHours(0, 0, 0, 0);
    const hits = []; let other = 0;
    for await (const m of c.fetch({ since }, { envelope: true, uid: true })) {
      const f = m.envelope.from && m.envelope.from[0] || {};
      const line = `${f.name || ''} <${f.address || ''}> | ${m.envelope.subject || ''}`;
      if (JOB.test(line) && !NOT_JOB.test(line)) hits.push({ m, line }); else other++;
    }
    for (const { m, line } of hits) {
      const d = new Date(m.envelope.date);
      console.log(`${d.toISOString().slice(5, 16).replace('T', ' ')} | ${line}`);
      if (readRe && readRe.test(line)) {
        const { content } = await c.download(m.uid, '1', { uid: true }).catch(() => c.download(m.uid, undefined, { uid: true }));
        let body = ''; for await (const ch of content) body += ch.toString();
        body = body.replace(/=\r?\n/g, '').replace(/=3D/g, '=').replace(/<(style|head|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')
          .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/^[^\n]*[{};][^\n]*$/gm, '').replace(/=\r?\n/g, '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n');
        console.log(body.slice(0, +(process.env.MAXBODY || 3000)).split('\n').map(l => '    ' + l.trim()).filter(l => l.trim()).join('\n'));
      }
    }
    console.log(`# job mails ${hits.length}; other (not shown) ${other}`);
  } finally { lock.release(); }
  await c.logout();
})().catch(e => console.log('ERR', e.message));
