// Tailor the resume to one job description and report an ATS-style keyword match.
// node tailor.js <jd.txt> <Company> [--role "Job Title"]  -> writes jobs/<co>.json + out/<Name>_Resume_<Co>.pdf (record) + out/upload/<Co>/<Name>_Resume.pdf (UPLOAD THIS)
// Prints one JSON line: { match, matched, missing, pdf }.
// Only reorders and re-words with skills that are already in base.json; "missing" lists real gaps, never added.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const P = require('../config');
const base = JSON.parse(fs.readFileSync(path.join(__dirname, 'base.json'), 'utf8'));
// Everything written in base.json (lowercased): a JD term only counts as "matched" if it really appears here.
const BASE_TEXT = JSON.stringify(base).toLowerCase();
const args = process.argv.slice(2);
const ri = args.indexOf('--role');
const role = ri >= 0 ? args.splice(ri, 2)[1] : '';
const [jdPath, company] = args;
if (!jdPath || !company) { console.log('usage: node tailor.js <jd.txt> <Company> [--role "Title"]'); process.exit(1); }
const jd = fs.readFileSync(jdPath, 'utf8').toLowerCase();

// Term -> patterns. A term counts as "in the JD" if any pattern matches; "in the resume" if `have` is true.
// `say` is the wording put in the summary when the JD uses it (only for skills you really have).
const VOCAB = [
  ['Python', /\bpython\b/], ['FastAPI', /fast ?api/], ['REST APIs', /\brest(ful)?\b|\bapis?\b/], ['SQL', /\bsql\b/],
  ['PostgreSQL', /postgres/], ['Redis', /\bredis\b/], ['Vector Databases', /vector (db|database|store)|pinecone|faiss|chroma|qdrant|weaviate/],
  ['Docker', /docker|container/], ['Azure', /\bazure\b/], ['CI/CD', /ci ?\/ ?cd|continuous (integration|deployment)|github actions/],
  ['Linux', /\blinux\b|unix/], ['Git', /\bgit\b|github|gitlab/], ['Nginx', /nginx/], ['Monitoring', /monitoring|observability/],
  ['React', /\breact\b/], ['TypeScript', /typescript/], ['JavaScript', /javascript|\bjs\b/, true, 'JavaScript (TypeScript)'],
  ['LLMs', /\bllms?\b|large language model/], ['Generative AI', /gen ?ai|generative/], ['AI Agents', /\bagent(s|ic)?\b/],
  ['LangChain', /langchain/], ['LangGraph', /langgraph/], ['LlamaIndex', /llama ?index/], ['RAG', /\brag\b|retrieval[- ]augmented/],
  ['Embeddings', /embedding/], ['Prompt Engineering', /prompt/], ['LLM Evals', /\bevals?\b|evaluation/], ['MCP', /\bmcp\b|model context protocol/],
  ['OpenAI', /openai|gpt/], ['Claude', /claude|anthropic/], ['Gemini', /gemini/], ['Hugging Face', /hugging ?face|transformers/],
  ['Machine Learning', /machine learning|\bml\b/], ['NLP', /\bnlp\b|natural language/], ['Deep Learning', /deep learning|neural/, true, 'TensorFlow'],
  ['TensorFlow', /tensorflow/], ['Scikit-learn', /scikit|sklearn/], ['Pandas', /pandas/], ['NumPy', /numpy/], ['Computer Vision', /computer vision|opencv|\bcv\b/, true, 'OpenCV'],
  ['Time-Series Forecasting', /forecast|time[- ]series/], ['Anomaly Detection', /anomal/], ['Data Pipelines', /pipeline|etl/],
  ['Data Analysis', /data analy|analytics/], ['Power BI', /power ?bi/], ['Tableau', /tableau/], ['Excel', /\bexcel\b/],
  ['Guardrails', /guardrail/], ['Red Teaming', /red[- ]team/], ['Security', /security|owasp/], ['Testing', /\btest(ing|s)?\b|\bqa\b/, true, 'automated testing in CI'],
  ['Microservices', /microservice/], ['AWS', /\baws\b|amazon web services/], ['GCP', /\bgcp\b|google cloud/],
  ['Kubernetes', /kubernetes|\bk8s\b/], ['Java', /\bjava\b(?!script)/], ['Spring', /\bspring\b/], ['Node.js', /node\.?js/],
  ['MongoDB', /mongo/], ['MySQL', /mysql/], ['Kafka', /kafka/], ['Spark', /\bspark\b|pyspark/],
  ['Selenium', /selenium/], ['Playwright', /playwright/], ['Django', /django/], ['Flask', /\bflask\b/], ['PyTorch', /pytorch/], ['C++', /c\+\+|\bc\/c\+\+/], ['C#', /c#/, false],
  ['ONNX Runtime', /\bonnx/], ['Object Detection', /object detection|\byolo/, true, 'YOLOv8 object detection'], ['Edge AI', /\bedge (ai|device|inference)|on-device/],
  ['Embedded', /embedded/, false], ['RTOS', /\brtos\b|freertos/, false], ['Android', /android/],
  ['Go', /\bgolang\b/], ['Angular', /angular/], ['Airflow', /airflow/], ['Terraform', /terraform/], ['Rust', /\brust\b/, false],
];
// Self-study skills: never claimed as work experience in the summary,
// and the self-study line shows ONLY the ones this JD asks for, placed near the end of the skills list.
const SELF_I = base.skills.findIndex(s => /self-study/i.test(s[0]));
// Since 5 Dec the self-study skills sit inside their normal skill groups; base.selfStudyHidden still lists
// them so the summary never claims them as work experience.
const SELF = SELF_I >= 0 ? base.skills[SELF_I][1].split(',').map(x => x.trim()).filter(Boolean) : (base.selfStudyHidden || []);
const isSelf = name => SELF.some(s => s.toLowerCase() === name.toLowerCase() || s.toLowerCase().startsWith(name.toLowerCase() + ' '));
const inJd = VOCAB.filter(([, re]) => re.test(jd));
const have = v => v[2] !== false && v[1].test(BASE_TEXT);
const matched = inJd.filter(have);
const missing = inJd.filter(v => !have(v)).map(v => v[0]);
const match = inJd.length ? Math.round(100 * matched.length / inJd.length) : 100;
const hits = s => matched.reduce((n, [, re]) => n + (re.test(s.toLowerCase()) ? 1 : 0), 0);
const order = (list, text) => list.map((x, i) => [i, hits(text(x))]).sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([i]) => i);

// Summary: base facts, with the JD's own wording for skills that are really there (exact keywords help ATS).
const top = matched.filter(v => !isSelf(v[0])).map(v => v[3] || v[0]).slice(0, 6);
if (!top.length) top.push(...(P.coreSkills || []).slice(0, 3));
const selfShown = SELF.filter(s => matched.some(v => s.toLowerCase() === v[0].toLowerCase() || s.toLowerCase().startsWith(v[0].toLowerCase() + ' ')));
const title = /data (analyst|scien)/i.test(role) && P.dataHeadline ? P.dataHeadline : P.headline;
const summary = `${title} with ${P.experienceText} of professional experience in ${top.join(', ')}. ` + (base.summaryTail || '');

const spec = {
  summary,
  skillOrder: order(base.skills, ([k, v]) => k + ' ' + v).filter(i => base.skills[i][0] !== 'Spoken Languages' && i !== SELF_I)
    .concat(selfShown.length && SELF_I >= 0 ? [SELF_I] : []).concat(base.skills.findIndex(s => s[0] === 'Spoken Languages')).filter(i => i >= 0),
  selfStudy: selfShown.join(', '),
  // extra (non-core) skills appear only when this JD asks for them
  extraSkills: Object.values(base.skillsExtra || {}).flat().filter(x => matched.some(([, re]) => re.test(x.toLowerCase()))),
  projectOrder: order(base.projects, ([k, v]) => k + ' ' + v),
  bulletOrder: base.experience.map(e => order(e.bullets, b => b)),
};
const slug = company.replace(/[^A-Za-z0-9]+/g, '');
const jobFile = path.join('jobs', slug.toLowerCase() + '.json');
const pdf = path.join('out', P.resumeFile.replace('.pdf', `_${slug}.pdf`));
fs.writeFileSync(path.join(__dirname, jobFile), JSON.stringify(spec, null, 2));
execFileSync('node', ['make-resume.js', jobFile, pdf], { cwd: __dirname, stdio: 'ignore' });
// Upload copy: file name must never contain the company.
const upDir = path.join(__dirname, 'out', 'upload', slug); fs.mkdirSync(upDir, { recursive: true });
const upload = path.join(upDir, P.resumeFile); fs.copyFileSync(path.join(__dirname, pdf), upload);
console.log(JSON.stringify({ match, matched: matched.map(v => v[0]), missing, pdf: upload }));
