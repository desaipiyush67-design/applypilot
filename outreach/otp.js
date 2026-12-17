// Read the newest verification code from Gmail over IMAP (no browser; uses the App Password).
// node otp.js <from-address-or-text> [minutes=30]   -> prints the code, or "none"
// node otp.js <from> [minutes] --link <url-text>      -> prints the first link containing <url-text> (e.g. Workday verify links)
const { ImapFlow } = require('imapflow');
const fs = require('fs');
const path = require('path');

(async () => {
  const args = process.argv.slice(2);
  const li = args.indexOf('--link');
  const linkText = li >= 0 ? args.splice(li, 2)[1] : null;
  const [from, minutes = '30'] = args;
  const pass = fs.readFileSync(path.join(__dirname, '..', 'secrets', 'gmail-app-password.txt'), 'utf8').replace(/\s+/g, '');
  const client = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user: require('../config').email, pass }, logger: false });
  await client.connect();
  const lock = await client.getMailboxLock('INBOX');
  try {
    const since = new Date(Date.now() - +minutes * 60000);
    const uids = await client.search({ since, from });
    let code = 'none';
    for (const uid of (uids || []).slice(-3).reverse()) {
      const msg = await client.fetchOne(uid, { source: true, envelope: true });
      if (msg.envelope.date < since) continue;
      const raw = msg.source.toString().replace(/=\r?\n/g, '').replace(/=3D/g, '=');
      if (linkText) {
        const link = (raw.match(/https?:\/\/[^\s"'<>]+/g) || []).find(u => u.includes(linkText));
        if (link) { code = link.replace(/&amp;/g, '&'); break; }
        continue;
      }
      const text = raw.replace(/<[^>]+>/g, ' ');
      const m = text.match(/(?:code|OTP|passcode|verification)[^0-9]{0,40}([A-Z0-9]{1,6}-)?(\d{4,8})\b/i) || text.match(/\b(\d{6})\b/);
      if (m) { code = m[2] || m[1]; break; }
    }
    console.log(code);
  } finally { lock.release(); await client.logout(); }
})().catch(e => { console.log('ERR ' + e.message); process.exit(1); });
