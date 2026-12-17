#!/usr/bin/env node
// ApplyPilot setup wizard: `npm run setup`
// 1. asks for your resume and the answers job forms always ask (name, salary, notice period, ...)
// 2. asks how the AI agents should run: Claude Code (your Claude login), an Anthropic API key, or rule-based only
// 3. writes config/profile.json, resume/base.json, fast/answers.json, the browser helper scripts and empty logs.
// Re-run it any time; existing answers are offered as defaults.
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const ROOT = __dirname;
const p = (...a) => path.join(ROOT, ...a);
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
// Line iterator instead of rl.question, so piped answers (tests, scripts) are not lost.
const lines = rl[Symbol.asyncIterator]();
const ask = async (q, def = '') => {
  process.stdout.write(`${q}${def !== '' ? ` [${def}]` : ''}: `);
  const { value, done } = await lines.next();
  if (!process.stdin.isTTY) process.stdout.write((done ? '' : value) + '\n');
  return (done ? '' : value).trim() || String(def);
};
const askList = async (q, def = []) => (await ask(q + ' (comma-separated)', def.join(', '))).split(',').map(s => s.trim()).filter(Boolean);
const choose = async (q, opts, def = 1) => {
  console.log('\n' + q);
  opts.forEach((o, i) => console.log(`  ${i + 1}) ${o}`));
  const n = parseInt(await ask('Choose', def), 10);
  return opts[(n >= 1 && n <= opts.length ? n : def) - 1];
};
const esc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const CSVS = {
  'outreach/applications-log.csv': 'date,source,company,role,applied_via,resume,status,job_url',
  'outreach/linkedin-outreach.csv': 'date_sent,name,profile_url,their_role,company,why,job_url,status,last_action,next_step',
  'outreach/recruiters.csv': 'date_found,status,email,title,company,url',
  'outreach/sent-log.csv': 'date,company,to,role,status',
  'outreach/bounced.csv': 'date,email,company,kind,reason',
  'outreach/companies.csv': 'company,domain,hiring_emails,other_emails,about,status',
  'applied-log.csv': 'date,status,title,company,url',
  'hr-contacts.csv': 'date_found,status,email,title,company,url',
  'external-jobs.csv': 'date_found,status,title,company,url',
  'replies-log.csv': 'logged_at,received,channel,from,company,type,action_needed,subject,snippet,matched_application,status,id',
  'agent-board.csv': 'time,agent,type,company,detail',
  'user-named-companies.csv': 'date_named,company,last_checked,result,next_action',
  'fast/watch-new.csv': 'date,site,title,exp,url',
};

// Optional: let Claude read the resume PDF and draft resume/base.json + profile defaults (API-key mode only).
async function draftFromResume(pdfPath) {
  const Anthropic = require('@anthropic-ai/sdk');
  const client = new Anthropic();
  const schema = {
    type: 'object', additionalProperties: false,
    required: ['firstName', 'lastName', 'email', 'phone', 'city', 'linkedin', 'github', 'currentEmployer', 'currentTitle', 'school', 'degree', 'discipline', 'graduationYear', 'coreSkills', 'base'],
    properties: {
      firstName: { type: 'string' }, lastName: { type: 'string' }, email: { type: 'string' }, phone: { type: 'string' },
      city: { type: 'string' }, linkedin: { type: 'string' }, github: { type: 'string' },
      currentEmployer: { type: 'string' }, currentTitle: { type: 'string' },
      school: { type: 'string' }, degree: { type: 'string' }, discipline: { type: 'string' }, graduationYear: { type: 'string' },
      coreSkills: { type: 'array', items: { type: 'string' } },
      base: {
        type: 'object', additionalProperties: false,
        required: ['name', 'contact', 'summary', 'summaryTail', 'skills', 'experience', 'projects', 'education'],
        properties: {
          name: { type: 'string' }, contact: { type: 'string' }, summary: { type: 'string' }, summaryTail: { type: 'string' },
          skills: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
          experience: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['title', 'org', 'dates', 'bullets'],
            properties: { title: { type: 'string' }, org: { type: 'string' }, dates: { type: 'string' }, bullets: { type: 'array', items: { type: 'string' } } } } },
          projects: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
          education: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  };
  const msg = await client.messages.create({
    model: 'claude-opus-5-5',
    max_tokens: 16000,
    output_config: { effort: 'low', format: { type: 'json_schema', schema } },
    messages: [{
      role: 'user', content: [
        { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: fs.readFileSync(pdfPath).toString('base64') } },
        { type: 'text', text: 'Extract this resume. Copy facts exactly; never invent anything. base.skills = [["Group name", "skill, skill, ..."], ...]. base.projects = [["Project name", "one-line description with tech and results"], ...]. base.summaryTail = one sentence about what the person built at work (no years). base.education = ["Degree, College", "Grade / extra detail", "Start – End dates"]. base.contact = "City | phone | email | linkedin | github". Missing fields = "".' },
      ],
    }],
  });
  if (msg.stop_reason === 'refusal') throw new Error('Claude declined to read this file');
  const text = msg.content.find(b => b.type === 'text');
  return JSON.parse(text.text);
}

(async () => {
  console.log('\n=== ApplyPilot setup ===\nPress Enter to keep the value in [brackets].\n');
  const old = fs.existsSync(p('config', 'profile.json')) ? JSON.parse(fs.readFileSync(p('config', 'profile.json'), 'utf8')) : {};
  const d = (k, v = '') => old[k] ?? v;

  // --- AI mode ---
  const mode = await choose('How should the AI agents run?', [
    'Claude Code - use my Claude login (subscription); agents live in .claude/agents',
    'Anthropic API key - I will paste a key (also lets setup read my resume PDF for me)',
    'Rule-based only - no AI; scripts and regex answers only',
  ], old.aiMode === 'api' ? 2 : old.aiMode === 'none' ? 3 : 1);
  const aiMode = mode.startsWith('Claude Code') ? 'claude-code' : mode.startsWith('Anthropic') ? 'api' : 'none';
  if (aiMode === 'api') {
    const key = await ask('Anthropic API key (sk-ant-..., saved to .env, never committed; Enter to keep current)', '');
    if (key) fs.writeFileSync(p('.env'), `ANTHROPIC_API_KEY=${key}\n`);
    const env = fs.existsSync(p('.env')) ? fs.readFileSync(p('.env'), 'utf8').match(/ANTHROPIC_API_KEY=(\S+)/) : null;
    if (env) process.env.ANTHROPIC_API_KEY = env[1];
  }

  // --- Resume ---
  const resumePdf = await ask('\nPath to your resume PDF', d('resumeSource', ''));
  let draft = {};
  if (resumePdf && fs.existsSync(resumePdf)) {
    fs.mkdirSync(p('resume', 'source'), { recursive: true });
    fs.copyFileSync(resumePdf, p('resume', 'source', 'resume.pdf'));
    if (aiMode === 'api' && process.env.ANTHROPIC_API_KEY) {
      try { console.log('Reading your resume with Claude...'); draft = await draftFromResume(resumePdf); console.log('Done - check the defaults below.'); }
      catch (e) { console.log('Could not read the resume automatically (' + e.message + '). Fill resume/base.json by hand.'); }
    }
  } else if (resumePdf) console.log('File not found; skipping. You can fill resume/base.json by hand later.');
  const dd = (k, v = '') => old[k] ?? draft[k] ?? v;

  // --- Questions every job form asks ---
  console.log('\n--- About you (used to fill application forms) ---');
  const P = { aiMode, resumeSource: resumePdf };
  P.firstName = await ask('First name', dd('firstName'));
  P.lastName = await ask('Last name', dd('lastName'));
  P.email = await ask('Email used for applying (personal, not your work email)', dd('email'));
  P.phoneCountryCode = await ask('Phone country code', d('phoneCountryCode', '+91'));
  P.phone = (await ask('Phone number (digits only)', dd('phone'))).replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
  P.city = await ask('Your city', dd('city', 'Bengaluru'));
  P.cityRe = await ask('City spellings to accept in dropdowns (regex)', d('cityRe', P.city === 'Bengaluru' ? 'Bengaluru|Bangalore' : esc(P.city)));
  P.state = await ask('State / province', d('state', ''));
  P.country = await ask('Country', d('country', 'India'));
  P.nationality = await ask('Nationality', d('nationality', P.country === 'India' ? 'Indian' : ''));
  P.address = await ask('Postal address (optional)', d('address', ''));
  P.pincode = await ask('PIN / ZIP code (optional)', d('pincode', ''));
  P.linkedin = await ask('LinkedIn URL', dd('linkedin'));
  P.github = await ask('GitHub / portfolio URL', dd('github'));

  console.log('\n--- Work ---');
  P.currentEmployer = await ask('Current employer (never contacted or applied to; blank if none)', dd('currentEmployer'));
  P.currentTitle = await ask('Current job title', dd('currentTitle'));
  P.headline = await ask('Headline used in emails and resume summary', d('headline', P.currentTitle || 'Software Engineer'));
  P.experienceText = await ask('Total experience, in words (e.g. "10 months", "2 years")', d('experienceText', ''));
  P.experienceYears = Number(await ask('Total experience as a whole number of years (forms with integer fields)', d('experienceYears', 0)));
  P.maxExperienceAsked = Number(await ask('Skip jobs whose minimum experience is above (years)', d('maxExperienceAsked', 1)));
  P.currency = await ask('Salary currency', d('currency', P.country === 'India' ? 'INR' : 'USD'));
  P.currentCtc = Number(await ask('Current annual salary (number, e.g. 400000)', d('currentCtc', 0)));
  P.expectedCtc = Number(await ask('Expected annual salary (number)', d('expectedCtc', 0)));
  const lpa = n => P.currency === 'INR' ? `${+(n / 1e5).toFixed(1)} LPA (INR ${n.toLocaleString('en-IN')} per annum)` : `${P.currency} ${n.toLocaleString()} per year`;
  P.currentCtcText = d('currentCtcText', lpa(P.currentCtc));
  P.expectedCtcText = d('expectedCtcText', lpa(P.expectedCtc) + ' (negotiable)');
  const L = Math.round(P.expectedCtc / 1e5), C = Math.round(P.currentCtc / 1e5);
  P.currentCtcOpt = d('currentCtcOpt', P.currency === 'INR' ? `^${C} ?(lpa|lakh|l\\b)|^0 ?- ?${C + 1}|less than ${C + 1}` : `${C}`);
  P.expectedCtcOpt = d('expectedCtcOpt', P.currency === 'INR' ? `^${L} ?(lpa|lakh|l\\b)|less than ${L + 1}|up ?to ${L + 1}|^0 ?- ?${L + 1}` : `${L}`);
  P.noticeDays = Number(await ask('Notice period (days)', d('noticeDays', 15)));
  P.noticeText = d('noticeText', `${P.noticeDays} days or less`);

  console.log('\n--- Education ---');
  P.school = await ask('College / university', dd('school'));
  P.schoolSearch = await ask('Short name to search in school dropdowns', d('schoolSearch', P.school.split(/[ ,(]/).slice(0, 2).join(' ')));
  P.degree = await ask('Degree (e.g. "BE Computer Science and Engineering")', dd('degree'));
  P.degreeLevel = await ask('Degree level word used in dropdowns', d('degreeLevel', 'Bachelor'));
  P.discipline = await ask('Field of study', dd('discipline', 'Computer Science'));
  P.graduationYear = await ask('Graduation year', dd('graduationYear'));
  P.cgpa = await ask('CGPA / GPA (optional)', d('cgpa', ''));
  P.schoolPercent = await ask('Class X / XII percentage (optional)', d('schoolPercent', ''));
  P.dob = await ask('Date of birth DD/MM/YYYY (optional, some Indian forms require it)', d('dob', ''));
  P.gender = await ask('Gender (asked only when a form REQUIRES it; blank = decline)', d('gender', ''));

  console.log('\n--- Job search ---');
  P.searchRoles = await askList('Job titles to search', d('searchRoles', ['Software Engineer', 'Python Developer', 'AI Engineer', 'Data Analyst', 'QA Engineer']));
  P.defaultRole = await ask('Role name for cold emails without a posting', d('defaultRole', P.searchRoles[0] || 'Software Engineer'));
  P.cities = await askList('Cities you accept (first = preferred)', d('cities', [P.city]));
  P.coreSkills = await askList('Your core skills (a job must mention one of these)', dd('coreSkills', ['Python', 'SQL']));
  P.skillsTagline = await ask('3-4 skills for email subject lines', d('skillsTagline', P.coreSkills.slice(0, 3).join(', ')));
  P.workSkills = d('workSkills', P.coreSkills.map(s => esc(s.toLowerCase())).join('|'));
  P.neverContact = await askList('Companies to never apply to or contact (besides your employer)', d('neverContact', []));
  P.pendingDir = d('pendingDir', '');
  P.coldMail = d('coldMail', { intro: '', highlights: [], sideProject: '' });
  P.fitProofs = d('fitProofs', {});
  P.blockReSrc = [P.currentEmployer, ...P.neverContact].filter(Boolean).map(esc).join('|') || '$^';

  // --- Gmail (inbox check, OTP codes, recruiter emails) ---
  console.log('\n--- Gmail (optional) ---\nUsed to read job replies/OTP codes over IMAP and send recruiter emails over SMTP.\nCreate an App Password at https://myaccount.google.com/apppasswords (needs 2-step verification).');
  const appPw = await ask('Gmail App Password (Enter to skip / keep)', '');
  fs.mkdirSync(p('secrets'), { recursive: true });
  if (appPw) fs.writeFileSync(p('secrets', 'gmail-app-password.txt'), appPw.replace(/\s+/g, ''));

  // --- Write everything ---
  fs.mkdirSync(p('config'), { recursive: true });
  fs.writeFileSync(p('config', 'profile.json'), JSON.stringify(P, null, 2));

  if (!fs.existsSync(p('resume', 'base.json'))) {
    const base = draft.base || JSON.parse(fs.readFileSync(p('resume', 'base.example.json'), 'utf8'));
    base.name = base.name || `${P.firstName} ${P.lastName}`;
    fs.writeFileSync(p('resume', 'base.json'), JSON.stringify(base, null, 2));
  }

  // answers.json from the template
  const full = { ...P, fullName: `${P.firstName} ${P.lastName}`, phoneIntl: `${P.phoneCountryCode} ${P.phone}`.trim() };
  const fill = s => typeof s === 'string' ? s.replace(/\{\{(\w+)\}\}/g, (_, k) => full[k] ?? '') : s;
  const tpl = JSON.parse(fs.readFileSync(p('fast', 'answers.template.json'), 'utf8'));
  tpl.rules = tpl.rules.map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, fill(v)])))
    .filter(r => !(r.a === '' && !r.pending && !r.never && !r.tick));      // optional facts you left blank
  for (const r of tpl.rules) if (/gender|sex/.test(r.q) && !P.gender) { r.a = 'Decline to self-identify'; r.opt = 'decline|prefer not'; }
  fs.writeFileSync(p('fast', 'answers.json'), JSON.stringify(tpl, null, 1));

  // Browser-sandbox helpers can't read files, so the profile is baked in.
  const rootFwd = ROOT.replace(/\\/g, '/');
  for (const f of ['mcp-helpers', 'mcp-easyapply']) {
    const src = fs.readFileSync(p('outreach', f + '.template.js'), 'utf8');
    fs.writeFileSync(p('outreach', f + '.js'), src.replace(/__ROOT__/g, rootFwd).replace('__PROFILE__', JSON.stringify(full)));
  }

  for (const [f, head] of Object.entries(CSVS)) if (!fs.existsSync(p(f))) { fs.mkdirSync(path.dirname(p(f)), { recursive: true }); fs.writeFileSync(p(f), head + '\n'); }
  if (!fs.existsSync(p('blocklist.txt'))) fs.writeFileSync(p('blocklist.txt'), '# one company or keyword per line; never applied to or contacted\n' + [P.currentEmployer, ...P.neverContact].filter(Boolean).join('\n') + '\n');
  for (const dir of ['resume/out', 'resume/jds', 'resume/jobs', 'resume/companies', 'pending', 'profiles']) fs.mkdirSync(p(dir), { recursive: true });

  console.log(`
Setup done.
  - Profile:      config/profile.json   (edit any time, then re-run setup to rebuild answers)
  - Resume facts: resume/base.json      ${draft.base ? '(drafted from your PDF - CHECK IT)' : '(fill it in - copy your resume content)'}
  - Build resume: npm run resume
  - Next steps:   see README.md "Daily use"
  ${aiMode === 'claude-code' ? 'Agents: open this folder in Claude Code and say "daily run".' : aiMode === 'api' ? 'Agents: Claude Code picks up ANTHROPIC_API_KEY from your shell; export it from .env before starting `claude`.' : 'Rule-based mode: use the npm scripts; agents are not used.'}
`);
  rl.close();
})().catch(e => { console.error(e); rl.close(); process.exit(1); });
