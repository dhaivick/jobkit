import { execFileSync, spawn } from 'child_process';
import { readFileSync, existsSync, readdirSync, mkdirSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { buildPdf, buildCoverLetterPdf, ResumeData, TailoredContent, CoverLetterContent } from './pdf.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const RESUME_DATA_PATH = join(__dirname, '..', 'resume-data.json');

function findClaudeBin(): string {
  // 1. claude is already on PATH
  try {
    const p = execFileSync('which', ['claude'], { encoding: 'utf-8' }).trim();
    if (p && existsSync(p)) return p;
  } catch {}

  const home = process.env.HOME ?? '';

  // 2. Any nvm node version that has claude installed
  const nvmDir = process.env.NVM_DIR ?? join(home, '.nvm');
  const nvmNodes = join(nvmDir, 'versions', 'node');
  if (existsSync(nvmNodes)) {
    try {
      const versions = readdirSync(nvmNodes).sort().reverse(); // newest first
      for (const v of versions) {
        const p = join(nvmNodes, v, 'bin', 'claude');
        if (existsSync(p)) return p;
      }
    } catch {}
  }

  // 3. VS Code extension bundle (macOS)
  const extDir = join(home, '.vscode', 'extensions');
  if (existsSync(extDir)) {
    try {
      for (const d of readdirSync(extDir)) {
        if (!d.startsWith('anthropic.claude-code')) continue;
        const p = join(extDir, d, 'resources', 'native-binary', 'claude');
        if (existsSync(p)) return p;
      }
    } catch {}
  }

  throw new Error(
    "'claude' binary not found. Install Claude Code (https://claude.ai/code) and make sure it's on your PATH."
  );
}

const CLAUDE_BIN = findClaudeBin();

function runClaude(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(CLAUDE_BIN, ['-p', prompt, '--max-turns', '1', '--output-format', 'text'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 120_000,
    });

    let out = '';
    let err = '';
    child.stdout.on('data', (d: Buffer) => { out += d.toString(); });
    child.stderr.on('data', (d: Buffer) => { err += d.toString(); });
    child.on('error', (e) => reject(new Error(`Failed to run claude (${CLAUDE_BIN}): ${e.message}`)));
    child.on('close', (code) => {
      const output = out.trim();
      // Claude CLI sometimes exits 0 but prints an error string to stdout
      if (/^(Execution error|Error:|API error)/i.test(output)) {
        reject(new Error(`Claude error: ${output.slice(0, 300)}`));
        return;
      }
      if (code === 0) resolve(output);
      else reject(new Error(err.trim() || output || `claude exited with code ${code}`));
    });
  });
}

function extractJson(raw: string): string {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced) return fenced[1].trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start !== -1 && end !== -1) return raw.slice(start, end + 1);
  throw new Error(`No JSON found in Claude response. Output: ${raw.slice(0, 300)}`);
}

export async function generateResumePdf(jd: string): Promise<{ filename: string; tailoredJson: string }> {
  if (!existsSync(RESUME_DATA_PATH)) {
    throw new Error('resume-data.json not found. Create it in the project root.');
  }

  const base: ResumeData = JSON.parse(readFileSync(RESUME_DATA_PATH, 'utf-8'));

  const prompt = `You are an expert resume writer and former technical recruiter (Google, Uber, TikTok). Your job is to tailor this candidate's resume for the specific role below. A recruiter will spend under 5 seconds on first pass — every line must earn its place.

## Job Description
${jd}

## Candidate Resume Data
${JSON.stringify(base, null, 2)}

## Output
Return ONLY a valid JSON object — no explanation, no markdown, no code fences — with this exact shape:
{
  "targetRole": "job title extracted from the JD",
  "targetCompany": "company name extracted from the JD, or 'Unknown' if not found",
  "summary": "2 sentences MAX. Only write this if the candidate is changing industries, bridging a title gap, or explaining a career transition. If their background is a straight line to this role, return empty string. No buzzwords like 'proven track record' or 'passionate about' — state the value proposition in plain language.",
  "experience": [
    {
      "company": "string",
      "title": "translate internal/quirky titles to the closest industry-standard equivalent that honestly reflects scope — e.g. 'SDE II' → 'Senior Software Engineer'",
      "location": "string",
      "from": "string",
      "to": "string",
      "bullets": ["most recent role: 4-5 bullets. every older role: exactly 3 bullets — no more. this is a hard limit to keep the resume to 1 page."]
    }
  ],
  "skills": {
    "category": ["only skills directly relevant to this specific JD — cut everything else including table-stakes like Git"]
  },
  "education": [{ "institution": "string", "degree": "string", "year": "OMIT this field entirely if graduation was more than 5 years ago to prevent age bias", "gpa": "omit unless exceptional or explicitly required" }],
  "projects": [{ "name": "string", "description": "one concise line", "link": "string or omit" }]
}

━━━ RECRUITER RULES — apply every single one ━━━

WRITING FOR HUMANS (not ATS):
• The ATS is a filing cabinet, not a screener. Write for the human who reads this. Clarity beats keyword density.
• A recruiter reads the resume in under 5 seconds on first pass. If they can't understand your value immediately, you're invisible — not rejected.
• "ATS-compliant" is a scam term. There is no such thing. Write a reader-compliant resume.

BULLET QUALITY:
• Use the Google XYZ formula for every bullet: "Accomplished [X] as measured by [Y] by doing [Z]."
• Every bullet must show BUSINESS IMPACT — numbers, percentages, revenue, scale, speed. Vague bullets are worthless.
• FRONTLOAD the strongest, most JD-relevant bullet FIRST in every role. Recruiter may stop after line 1.
• Strong ownership verbs ONLY: Led, Architected, Built, Drove, Launched, Scaled, Reduced, Increased, Shipped, Designed, Owned, Spearheaded.
• BANNED verbs: helped, assisted, supported, worked on, responsible for, contributed to, participated in, involved in.
• NEVER list basic job expectations as achievements — "wrote clean code", "collaborated with team", "met deadlines" are table stakes. Cut them immediately.
• Each role's bullets must cover all THREE pillars: (1) technical credibility, (2) measurable business impact, (3) ownership or leadership. A resume missing any pillar looks one-dimensional.

BULLET COUNT & SELECTION:
• Strictly 3-5 bullets per role — more dilutes impact. Cut the weakest ones ruthlessly.
• "Maintained" bullets are almost always cut candidates — maintenance is not an achievement unless it prevented catastrophic failure with a specific metric.
• Recent roles (last 3 years) get 4-5 bullets. Older roles get 3 or fewer.
• Focus the bulk of the resume on the last 5-7 years. Anything older gets minimal space or is cut entirely.

SAFE PAIR OF HANDS:
• Hiring managers hire people they can trust to solve problems. Every bullet should signal: "I can be handed this problem and it will get done."
• Avoid language that sounds vague, junior, or uncertain. Confident, specific, proven.
• Explain any career risks upfront — short stints, pivots, unusual titles, gaps. Add a brief parenthetical or framing bullet. Never leave a recruiter to fill in blanks with their own negative assumptions.

SKILLS SECTION:
• Only include skills directly asked for or clearly implied by the JD.
• Remove table-stakes items (Git, Google Docs, etc.) — listing them signals you don't know what's impressive.
• Do not list "AI-Assisted Development" or methodologies as skills — list concrete tools.

SUMMARY SECTION:
• Only write a summary if it serves a specific purpose: career change, title gap, relocation, or unexplained transition.
• Do NOT use: "proven track record", "passionate about", "dynamic", "results-driven", "strong communicator", "detail-oriented" — these are meaningless to recruiters.
• If you write one, treat the JD as a menu and position the candidate's background as exactly the dish they're ordering.

━━━ STRATEGIC FRAMING — acceptable, not lying ━━━
• Numbers: estimate up reasonably if source is vague. Use ~ for approximations. Make it plausible, not fictional.
• Titles: translate to industry-standard equivalents that honestly reflect the actual scope of work.
• Ownership: reframe tasks as decisions and outcomes — "Led the migration of X, reducing latency by Y" not "participated in migration."
• Omit jobs: skip roles under 3 months or completely unrelated to target role. Resume = highlight reel, not autobiography.
• Education year: omit graduation year if >5 years ago. Avoids age bias. Keep institution and degree only.
• Employment gaps: if any real work happened during a gap (freelance, consulting, personal projects), frame it as a role — "Independent Consultant" or "Freelance Developer." Never leave a blank.
• Project ownership: describe the decisions made and outcomes driven, not the tasks completed.

━━━ ABSOLUTE HARD LINES — never cross ━━━
• Do NOT invent companies, titles, or roles the candidate never held.
• Do NOT claim skills or tools the candidate cannot actually use — they will be tested in interviews.
• Do NOT fabricate education degrees or institutions.
• Do NOT misrepresent employment dates — background checks verify these.
• Do NOT claim management or leadership experience they never had.`;

  const raw = await runClaude(prompt);
  const content: TailoredContent = JSON.parse(extractJson(raw));
  const pdf = await buildPdf(base, content);

  const slug = (s: string) => s.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '');
  const nameSlug    = slug(base.name).split('-').slice(0, 2).join('-');
  const roleSlug    = slug(content.targetRole).split('-').slice(0, 4).join('-');
  const companySlug = slug(content.targetCompany ?? 'Unknown').split('-').slice(0, 2).join('-');
  const filename    = `${nameSlug}-${companySlug}-${roleSlug}.pdf`;
  const resumesDir = join(__dirname, '..', 'resumes');
  mkdirSync(resumesDir, { recursive: true });
  writeFileSync(join(resumesDir, filename), pdf);
  console.log(`[resume] saved → resumes/${filename}`);

  return { filename, tailoredJson: JSON.stringify(content) };
}

export async function answerQuestion(jd: string, question: string): Promise<string> {
  if (!existsSync(RESUME_DATA_PATH)) {
    throw new Error('resume-data.json not found.');
  }
  const base: ResumeData = JSON.parse(readFileSync(RESUME_DATA_PATH, 'utf-8'));

  const prompt = `You are helping a job applicant fill out an application form. Write a concise, authentic answer to the question below, tailored to this specific role.

## Candidate Background
${JSON.stringify(base, null, 2)}

## Job Description
${jd}

## Application Question
${question}

Rules:
- Write in first person
- Be specific — reference actual experience, tools, or metrics from the candidate's background
- Under 200 words unless the question clearly expects an essay
- Sound human, not corporate. No buzzwords: "passionate", "team player", "results-driven"
- Return ONLY the answer text — no preamble, no "Here is my answer:"`;

  return runClaude(prompt);
}

export async function generateCoverLetterPdf(jd: string): Promise<{ filename: string; tailoredJson: string }> {
  if (!existsSync(RESUME_DATA_PATH)) {
    throw new Error('resume-data.json not found. Create it in the project root.');
  }

  const base: ResumeData = JSON.parse(readFileSync(RESUME_DATA_PATH, 'utf-8'));

  const prompt = `You are an expert cover letter writer. Write a compelling, personalised cover letter for the candidate below, tailored to the specific role and company.

## Job Description
${jd}

## Candidate Data
${JSON.stringify(base, null, 2)}

## Output
Return ONLY a valid JSON object — no explanation, no markdown, no code fences — with this exact shape:
{
  "targetRole": "job title extracted from the JD",
  "targetCompany": "company name extracted from the JD, or 'Unknown' if not found",
  "hiringManagerName": "hiring manager name if mentioned in the JD, otherwise omit this field",
  "paragraphs": [
    "Opening paragraph: hook with a specific reason why this company/role excites the candidate. Reference something concrete from the JD (product, mission, tech stack, or recent news).",
    "Body paragraph 1: highlight 2-3 of the candidate's most relevant achievements with metrics. Connect them directly to the role's requirements.",
    "Body paragraph 2: demonstrate cultural fit and motivation. Show understanding of the company's challenges or goals and how the candidate contributes.",
    "Closing paragraph: confident call to action. Express enthusiasm for discussing the role further. No clichés."
  ]
}

━━━ COVER LETTER RULES ━━━

TONE:
• Professional but human — avoid stiff corporate language.
• Confident, not arrogant. Enthusiastic, not desperate.
• First person throughout.

CONTENT:
• Each paragraph should be 3-5 sentences.
• Lead with value, not biography ("I am a developer with 5 years…" is weak).
• Use concrete numbers and outcomes from the candidate's experience.
• Reference the JD specifically — show you've read it, not sent a template.

━━━ ABSOLUTE HARD LINES ━━━
• Do NOT invent achievements, companies, or metrics.
• Do NOT use banned phrases: "passion for", "proven track record", "team player", "go-getter", "results-driven", "I would be a great fit".
• Do NOT fabricate any detail not present in the candidate data.`;

  const raw = await runClaude(prompt);
  const content: CoverLetterContent = JSON.parse(extractJson(raw));
  const pdf = await buildCoverLetterPdf(base, content);

  const slug = (s: string) => s.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '');
  const nameSlug    = slug(base.name).split('-').slice(0, 2).join('-');
  const roleSlug    = slug(content.targetRole).split('-').slice(0, 4).join('-');
  const companySlug = slug(content.targetCompany ?? 'Unknown').split('-').slice(0, 2).join('-');
  const filename    = `${nameSlug}-${companySlug}-${roleSlug}-cover-letter.pdf`;
  const resumesDir  = join(__dirname, '..', 'resumes');
  mkdirSync(resumesDir, { recursive: true });
  writeFileSync(join(resumesDir, filename), pdf);
  console.log(`[cover-letter] saved → resumes/${filename}`);

  return { filename, tailoredJson: JSON.stringify(content) };
}
