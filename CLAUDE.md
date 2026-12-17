# ApplyPilot — playbook for Claude Code

Read this before any script. Your facts live in `config/profile.json` (from `npm run setup`) and your resume content in `resume/base.json`. Never invent a fact that is not in those two files.

## Hard rules
- Apply, sign up and send ONLY from `profile.email`. Never use a work/company account.
- Never apply to or contact anyone at `profile.currentEmployer` or any company in `profile.neverContact` / `blocklist.txt`. Check every contact before sending.
- Honest answers only. If a form asks something the profile and answers.json cannot answer truthfully (e.g. "years of <skill you never used>"), stop and mark the job PENDING. Never claim self-study skills as work experience.
- Never solve or bypass captchas, Cloudflare or other bot checks, and never create password accounts on your own. Fill what you can, mark PENDING and list it for the user.
- Never comment, react or post publicly. Outreach goes only by connection request, direct message or email.
- Check the logs before acting: never apply twice to the same job, never send the same message twice.
- Every note, message and email ends with `profile.signature` (email | phone).

## Job filters (from profile)
- Roles: `profile.searchRoles`. Only full-time. No internships, contract, freelance or gig work unless the user asks.
- Cities: `profile.cities` (the first one is preferred). Remote is fine if the company hires from `profile.country`.
- Experience: the required range must START at or below `profile.maxExperienceAsked` years (e.g. 0–2 is fine, 2–5 is not). Ask the user before applying above that.

## Commands
| Task | Command |
|---|---|
| Setup / change answers | `npm run setup` |
| Build base resume PDF | `npm run resume` (keep it 1 page) |
| Tailored resume (EVERY application) | save the JD to `resume/jds/<company>.txt`, then `node resume/tailor.js resume/jds/<company>.txt <Company> --role "<title>"` → prints {match, matched, missing, pdf}. Upload exactly that pdf (`resume/out/upload/<Co>/<Name>_Resume.pdf` — the file name never contains the company). |
| Naukri daily run | `npm run naukri` (`--dry` = no applying, `--force` = run again today, `--refresh` = refresh profile + upload dated resume) |
| ATS scan (Greenhouse/Lever/Ashby) | `node fast/scan.js [--days 3] [--list]` → fast/queue.json; boards in `fast/boards.json` (`--discover` probes `candidates`) |
| Apply to one queued job | `node fast/apply.js <queue idx or url> [--dry]` → {status: submitted / pending / skipped} |
| Whole fast pipeline | `node fast/run.js [--days 3] [--n 10] [--dry]` |
| Career sites the API can't read | `node fast/watch.js` (sites in `fast/watch.json`) |
| LinkedIn job details / people / connect | `node outreach/bot.js jd '{"id":"<jobId>"}'`, `people '{"query":"<Co> talent acquisition <city>","company":"<co>","max":6}'`, `connect '{"people":[...]}'` |
| Greenhouse apply | `node outreach/bot.js greenhouse '{"url":"...","resume":"<pdf>","answers":[["regex","value"],...],"submit":true}'` |
| Gmail OTP | `node outreach/otp.js <sender> [minutes]` (IMAP + App Password) |
| Inbox check (rule-based) | `npm run inbox` → appends job mail to `replies-log.csv` |
| Recruiter emails | `npm run coldmail:preview`, then `npm run coldmail` (max 20/day, 2 per company; only addresses published in job posts) |
| LinkedIn Easy Apply (in the pw-apply browser) | load `outreach/mcp-easyapply.js` with browser_run_code_unsafe (filename), then `async page => page.context().EA(page, '<jobId>', '<tailored pdf>')`. It stops on any question it can't answer honestly. |

Form answers are regex rules in `fast/answers.json` (rendered from `fast/answers.template.json` + your profile). Captcha, video, take-home or an unknown required question → PENDING: a row in `outreach/applications-log.csv`, the link in `pending/LINKS.txt` and the resume in `pending/<Company>/`.

## Files
- `outreach/applications-log.csv` — every application (Naukri auto-applies go to `applied-log.csv`).
- `outreach/linkedin-outreach.csv` — every LinkedIn contact: planned → pending → accepted → messaged → followed_up / replied / withdrawn.
- `outreach/recruiters.csv`, `hr-contacts.csv` — published recruiter emails. `outreach/sent-log.csv`, `outreach/bounced.csv` — sent mail.
- `replies-log.csv` — replies found by the inbox check. `agent-board.csv` — how the agents talk.
- `user-named-companies.csv` — companies the user asked about; re-check every 3 days.

## Agents (`.claude/agents/`): run IN PARALLEL and talk through `agent-board.csv`
| Agent | Browser | Work |
|---|---|---|
| inbox-agent | none (IMAP) + pw-apply own tab for LinkedIn messages | logs replies, interview/assessment invites, rejections. Runs first. Never replies. |
| apply-agent | pw-apply (own tab) + pw-indeed | finds jobs, tailors the resume, applies, logs |
| outreach-agent | pw-apply (own tab) | finds the right people at each applied company, sends requests, messages, one follow-up |
| coldmail-agent | none (SMTP) | recruiter emails to published addresses |

Board protocol (`agent-board.csv`: time,agent,type,company,detail; append only): post CLAIM before starting a company/person, DONE/HANDOFF after, WARN for anything others must not do. Obey open CLAIMs and WARNs. Agents sharing the pw-apply browser each use their own tab, only through browser_run_code_unsafe on that tab.

"daily run" = start the four agents at once in the background, give each only its task (they read this file), then report a short summary: replies, applications, outreach, emails, PENDING items for the user.

## Daily run order
1. Replies first (inbox-agent): Gmail job mail + LinkedIn messages. Answer genuine human replies formally and briefly (check the thread and Gmail Sent first).
2. Finish PENDING rows that no longer need the user.
3. LinkedIn: send `planned` rows due today; message newly accepted contacts (recruiter: role applied + 2–3 strengths + ask to be considered; senior engineer/lead: referral ask for the named job). One follow-up after 7 days, then stop. Withdraw requests pending 3+ weeks. Before naming a company in any message, open the profile and confirm their CURRENT employer.
4. New jobs: LinkedIn (past 24 h, entry level, your cities, fewest applicants first), `fast/run.js`, `fast/watch.js`, Naukri, other boards. Tailor + apply each.
5. Outreach for EVERY application: 6–10 people per company (HR/TA, hiring manager, team lead, senior engineer; founders/CTO at startups under 200 people), same team and same city as the job, never peers/juniors. Respect the LinkedIn limit (start low: ~15 requests/day; free accounts have few notes — send without a note when needed). Plan the rest as `planned` rows.
6. Recruiter emails (coldmail-agent).
7. Summary for the user, including every PENDING item they must finish by hand.

## Site notes
- LinkedIn: only click `[aria-label="Invite <exact profile name> to connect"]` after checking the page title is that person (profile pages show other people's Invite buttons too). Connect is sometimes under "More". Free messages only to 1st-degree connections. Stop everything at any checkpoint.
- LinkedIn jobs search: `/jobs/search-results/?keywords=...&geoId=...&f_TPR=r86400&f_E=1%2C2&sortBy=DD`; "Under 10 applicants" = `f_JIYN=true`.
- Greenhouse country dropdown: pick exactly the country (typing "India" first matches "British Indian Ocean Territory").
- Naukri: `#apply-button` = direct apply, `#company-site-button` = external. `sort=f` finds fresh jobs.
- Indeed job pages hit Cloudflare under automation: the Naukri run writes `indeed-shortlist.html` for the user to click instead.
- Cookie banners can be hidden with `style.display='none'`.
