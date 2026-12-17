// One personal "fit line" for outreach: "I noticed <Company> <does X> — <real proof from base.json>."
// Deterministic keyword table. Proofs come from config/profile.json fitProofs (one real sentence per key, written by you);
// a key with no proof is skipped, so nothing is ever invented. No match => no line.
// CLI check: node fit-lines.js <text-file> <Company>
const fs = require('fs');
const PROOFS = require('../config').fitProofs || {};

// [key, company-text patterns (each match = 1 point), what the company does]; proof = PROOFS[key]
const FIT = [
  ['ai-safety', /\bai safety\b|\bred[- ]team|\bguardrail|\bprompt injection|\bjailbreak|\btrust (and|&) safety|\bresponsible ai|\bllm security|\bowasp/g,
    'works on AI safety and trust',],
  ['inference', /\binference\b|\bgpus?\b|\blatency\b|\bthroughput\b|\bserving\b|\bai infrastructure\b|\bcompute\b|\bcuda\b|\bkv[- ]cache/g,
    'works on AI infrastructure and model performance',],
  ['cv-automotive', /\bcomputer vision\b|\bvision ai\b|\bcameras?\b|\bimage recognition\b|\bobject detection\b|\bautomotive\b|\bvehicles?\b|\bdrivers?\b|\badas\b|\bdriver monitoring\b|\broad safety\b|\bvideo analytics\b/g,
    'works on computer vision and vehicle safety',],
  ['iot-data', /\biot\b|\bsensors?\b|\btelemetry\b|\bindustrial\b|\bmanufacturing\b|\bmqtt\b|\bscada\b|\breal[- ]time data\b|\bdata platform\b|\btime[- ]series\b|\bstreaming\b|\bdevices?\b|\benergy\b/g,
    'works with real-time IoT and industrial data',],
  ['agents', /\bai agents?\b|\bagentic\b|\bagents\b|\bllms?\b|\blarge language models?\b|\bgenerative ai\b|\bgen ?ai\b|\bcopilots?\b|\bautomation\b|\bautomate[sd]?\b|\bworkflows?\b|\bchatbots?\b|\bconversational ai\b/g,
    'is building AI agents and automation',],
  ['search-docs', /\bsearch\b|\bdocuments?\b|\bknowledge\b|\bretrieval\b|\brag\b|\bsemantic\b|\benterprise search\b|\bq&a\b|\bcontracts?\b|\bpdfs?\b/g,
    'works on search and knowledge over documents',],
  ['forecasting', /\bforecast(ing)?\b|\bpredictive\b|\banomal(y|ies)\b|\bpredictive maintenance\b|\bdemand planning\b/g,
    'works on predictive analytics',],
  ['dashboards', /\bdashboards?\b|\bvisuali[sz]ation\b|\banalytics\b|\bfrontend\b|\bfront-end\b|\breact\b|\breporting\b|\bmonitoring\b/g,
    'builds data products and dashboards',],
  ['testing', /\btesting\b|\bqa\b|\bquality assurance\b|\btest automation\b|\bsdet\b|\bselenium\b|\bci\/cd\b/g,
    'cares about software quality and testing',],
];
const MIN_SCORE = 2; // one stray nav-bar word is not enough

// Pick the best-matching row; ties go to the earlier (more specific) row.
function pickFit(text) {
  const t = String(text || '').toLowerCase();
  let best = null;
  for (const [key, re, does] of FIT) {
    const proof = PROOFS[key]; if (!proof) continue;
    const score = (t.match(re) || []).length;
    if (score >= MIN_SCORE && (!best || score > best.score)) best = { key, score, does, proof };
  }
  return best;
}

function fitLine(company, text) {
  const f = pickFit(text);
  if (!f || !company) return '';
  return `I noticed ${company} ${f.does} — ${f.proof}`;
}

module.exports = { FIT, pickFit, fitLine };

if (require.main === module) {
  const [file, company] = process.argv.slice(2);
  const text = fs.readFileSync(file, 'utf8');
  console.log(JSON.stringify({ fit: pickFit(text), line: fitLine(company, text) }));
}
