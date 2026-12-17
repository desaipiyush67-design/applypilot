# ApplyPilot

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE) ![Node 18+](https://img.shields.io/badge/node-%3E%3D18-brightgreen) ![Claude Code agents](https://img.shields.io/badge/agents-Claude%20Code-orange)

> **Set it up once, and it applies, follows up and tracks replies for you every day.**

**Quick start:** `git clone <this repo URL> applypilot && cd applypilot && npm install && npm run setup`

**An autopilot for your job hunt.** ApplyPilot finds fresh entry-level jobs, tailors your resume to each job description, fills in and submits application forms, finds the right people at each company, sends LinkedIn requests and recruiter emails, and watches your inbox for replies. You only step in for captchas, interviews and anything it can't answer honestly.

It runs in one of three modes:

| Mode | What runs | You need |
|---|---|---|
| **Claude Code** (recommended) | Four AI agents work in parallel (apply, outreach, cold mail, inbox) and coordinate through a shared board | [Claude Code](https://claude.com/claude-code) with your Claude login |
| **Anthropic API key** | Same agents, billed to your API key. Setup can also read your resume PDF and draft everything for you. | An API key from [console.anthropic.com](https://console.anthropic.com) |
| **Rule-based only** | The scripts on their own: regex form answers, keyword resume tailoring, IMAP inbox rules. No AI at all. | Nothing extra |

The rule-based parts stay rule-based in every mode: form answers come from `fast/answers.json`, resume tailoring is keyword matching against your own resume (`resume/tailor.js` never adds a skill you don't have), and the inbox checker uses fixed rules.

## What it does

- **Tailored resume for every application.** Each one is reordered and reworded from your real resume to match the job description, with an ATS keyword-match score, rendered as a one-page PDF. The file name never contains the company.
- **Auto-apply.**
  - Naukri daily run with direct apply, plus a queue of external jobs.
  - Greenhouse / Lever / Ashby boards through their public APIs (`fast/scan.js` → `fast/apply.js`).
  - LinkedIn Easy Apply, which stops instead of guessing when a question can't be answered truthfully.
  - Career sites that need a browser (`fast/watch.js`).
- **Outreach.** Finds HR/TA, hiring managers and senior engineers on the same team and in the same city. It sends connection requests with a guard that checks it's the exact person, then a first message and one follow-up.
- **Recruiter emails.** Sends to addresses that companies published themselves, up to 20 a day and 2 per company, each with the tailored resume and a one-line "why this company" fit sentence. Bounces are tracked.
- **Inbox.** Reads Gmail over IMAP (job mail only) and logs interview invites, assessments, rejections and human replies. It also reads OTP codes for application forms.
- **Safety rails.**
  - Never applies to or contacts your current employer or a blocklist.
  - Never bypasses captchas or bot checks.
  - Never submits a dishonest answer.
  - Never applies twice or sends the same message twice.

## Install

Requirements: Node.js 18+, Google Chrome, and Git.

```bash
git clone <this repo URL> applypilot
cd applypilot
npm install
npm run setup
```

`npm run setup` asks:

1. **How to run the AI:** Claude Code (your Claude login), an Anthropic API key, or rule-based only.
   - Claude Code: install it and run `claude` in this folder. If you already use Claude Code, nothing else is needed.
   - API key: the key is saved to `.env`, which is git-ignored. To use it with Claude Code too, run `export ANTHROPIC_API_KEY=...` (or `ant auth login`) before starting `claude`.
2. **Your resume (PDF).** In API-key mode, Claude reads it and drafts `resume/base.json` and the defaults for the next questions. Otherwise, copy your resume content into `resume/base.json`, using `resume/base.example.json` as the template.
3. **The questions every job form asks:**
   - name, email, phone, city, LinkedIn, GitHub
   - current employer and title, experience, current and expected salary, notice period
   - college, degree, graduation year
   - roles to search, cities you accept, core skills
   - companies to never contact
4. **Gmail App Password (optional).** Used to read replies and OTP codes and to send recruiter emails. Create one at <https://myaccount.google.com/apppasswords>.

Setup writes these files, all git-ignored:
- `config/profile.json`
- `resume/base.json`
- `fast/answers.json`, the form answers
- the browser helper scripts
- empty log files

Re-run it any time to change an answer.

Then build your base resume and check it:

```bash
npm run resume        # -> resume/out/resume.pdf (one page)
```

### Log in once

The scripts reuse logged-in Chrome profiles stored in `browser-profile/` and `profiles/`:

```bash
node outreach/bot.js login '{"minutes":6}'   # opens Chrome: log in to Naukri and LinkedIn, then close it
```

For the Claude Code agents, `.mcp.json` defines two Playwright browsers, `pw-apply` (LinkedIn and company sites) and `pw-indeed`. The first time an agent opens one, log in to LinkedIn or Indeed in that window.

## Daily use

**With Claude Code:** open the folder and type:

```
daily run
```

Four agents start in parallel:

- **inbox-agent** checks replies.
- **apply-agent** finds jobs, tailors your resume and applies.
- **outreach-agent** contacts people at every company you applied to.
- **coldmail-agent** emails published recruiter addresses.

They coordinate through `agent-board.csv` (CLAIM / DONE / HANDOFF / WARN), so they never duplicate work. At the end you get a summary, including a list of PENDING items (captchas, take-homes) to finish yourself from `pending/LINKS.txt`.

**Without AI (rule-based):**

```bash
npm run naukri             # Naukri: search, filter, apply (add --dry to only list)
npm run scan               # Greenhouse/Lever/Ashby boards -> fast/queue.json
npm run fast -- --n 10     # apply to the top 10 queued jobs (--dry fills forms without submitting)
npm run watch              # new postings on career sites in fast/watch.json
npm run inbox              # log job replies from Gmail
npm run coldmail:preview   # write the next recruiter-email batch to outreach/preview.txt
npm run coldmail           # send it
npm run tailor -- resume/jds/acme.txt Acme --role "Backend Engineer"
```

On Windows you can schedule `npm run naukri` in Task Scheduler; on macOS/Linux, use cron.

## Customize

| What | Where |
|---|---|
| Your facts, roles, cities, salary | `config/profile.json` (or re-run `npm run setup`) |
| Resume content | `resume/base.json`. Put skills you know from study but haven't used at work in `selfStudyHidden`; they're never claimed as work experience. |
| Answers to application questions | `fast/answers.template.json` (regex → answer). Re-run setup to render it. |
| Fit sentences in emails | `config/profile.json` → `fitProofs` (`{"agents": "I built ..."}`). Keys are listed in `outreach/fit-lines.js`. |
| Email body | `config/profile.json` → `coldMail.intro`, `coldMail.highlights[]`, `coldMail.sideProject` |
| ATS boards to scan | `fast/boards.json` (`node fast/scan.js --discover` finds which slugs exist) |
| Career sites to watch | `fast/watch.json` |
| Never apply / contact | `blocklist.txt`, `config/profile.json` → `neverContact` |
| Agent behaviour | `CLAUDE.md` and `.claude/agents/*.md` |

## Project layout

```
config.js                 loads config/profile.json for every script
setup.js                  the setup wizard
naukri.js                 Naukri daily run (search, filter, apply, external-job and HR-email queues)
fast/                     ATS pipeline: scan.js, apply.js, run.js, watch.js, answers.template.json
resume/                   tailor.js (JD match + reorder), make-resume.js (one-page PDF)
outreach/                 bot.js (LinkedIn/Greenhouse), cold-mail.js, inbox.js, otp.js, bounces.js, fit-lines.js
outreach/*.template.js    browser-side helpers for the agents (setup bakes your profile in)
.claude/agents/           apply, outreach, coldmail and inbox agents
CLAUDE.md                 the playbook the agents follow
```

## Privacy

Everything personal stays on your machine and is git-ignored:
- your profile, resume, logs and API key
- your Gmail App Password and browser logins

Nothing is sent anywhere except the job sites you apply to, Gmail, and, in API-key mode, Anthropic (only when setup reads your resume).

## Be a good citizen

Automating job sites can break their terms of service. Keep the daily limits low (LinkedIn especially), stay at a human pace, and stop when a site asks you to verify. ApplyPilot never solves captchas or bypasses bot checks on purpose; keep it that way. You are responsible for what gets sent in your name, so read the previews.

## Contributing

Issues and pull requests are welcome: new ATS adapters (Workday, SmartRecruiters, Keka...), more job boards, better form-answer rules, translations. If ApplyPilot helped you get an interview, a star helps other job seekers find it.

## License

MIT - see [LICENSE](LICENSE).
