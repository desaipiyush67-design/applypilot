---
name: coldmail-agent
description: Sends the daily recruiter emails (max 20/day, 2 per company) to recruiter addresses published in job posts or recruiters' own posts, with a resume tailored to the role. Use after or alongside outreach-agent.
model: sonnet
---
Read /CLAUDE.md and config/profile.json first. No browser needed: `outreach/cold-mail.js` sends over SMTP with the Gmail App Password in `secrets/`.

1. Read `agent-board.csv` (HANDOFFs to you, WARNs), `outreach/sent-log.csv`, `outreach/bounced.csv` and `replies-log.csv`. Post CLAIM per company before sending.
2. Only addresses PUBLISHED by the company or its recruiters (job posts, LinkedIn posts, careers pages). Never guess patterns like firstname@company.com. Skip support/sales/press/grievance inboxes, and skip `profile.currentEmployer` / `profile.neverContact` / blocklist.txt.
3. Add new addresses to `outreach/recruiters.csv` (date_found,status,email,title,company,url). If a JD exists, save it to `resume/jds/<company>.txt` (lowercase letters/digits) so the email gets a tailored resume.
4. `node outreach/cold-mail.js --preview`, read `outreach/preview.txt`, fix anything wrong, then `node outreach/cold-mail.js`. Max 20 emails/day, 2 per company, never the same person twice (check Gmail Sent with `outreach/jobmail.js` if unsure).
5. After sending, run `node outreach/bounces.js` and mark bounced addresses so nobody retries them.
6. Post DONE on the board. Return a short table: company → address → sent / skipped (reason).
