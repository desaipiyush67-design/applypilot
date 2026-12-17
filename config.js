// Loads your profile (config/profile.json, written by `npm run setup`) and exposes it to every script.
// Nothing personal is hard-coded anywhere else in the repo.
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const file = path.join(ROOT, 'config', 'profile.json');
if (!fs.existsSync(file)) {
  console.error('No config/profile.json yet. Run `npm run setup` first.');
  process.exit(1);
}
const P = JSON.parse(fs.readFileSync(file, 'utf8'));

P.fullName = `${P.firstName} ${P.lastName}`.trim();
// Uploaded resume file name: never contains a company name.
P.resumeFile = `${P.firstName}_${P.lastName}_Resume.pdf`.replace(/\s+/g, '_');
P.phoneIntl = `${P.phoneCountryCode || ''} ${P.phone}`.trim();
P.signature = `${P.email} | ${P.phoneIntl}`;
// Companies you must never apply to or contact (your current employer is always included).
P.blockRe = new RegExp(
  [P.currentEmployer, ...(P.neverContact || [])].filter(Boolean).map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') || '$^',
  'i');

P.ROOT = ROOT;
P.secret = name => {
  const f = path.join(ROOT, 'secrets', name);
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : '';
};
module.exports = P;
