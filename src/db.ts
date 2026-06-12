import Database, { type Database as DB } from 'better-sqlite3';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import type { JobPost } from './types/index.js';
import type { CareerJob } from './scrapers/career-page.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const db: DB = new Database(join(__dirname, '..', 'jobkit.db'));

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS jobs (
    id          TEXT PRIMARY KEY,
    title       TEXT NOT NULL,
    company     TEXT,
    location    TEXT,
    min_salary  REAL,
    max_salary  REAL,
    currency    TEXT,
    salary_interval TEXT,
    job_url     TEXT,
    description TEXT,
    site        TEXT,
    is_remote   INTEGER DEFAULT 0,
    posted_date TEXT,
    scraped_at  TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS pipeline (
    job_id      TEXT PRIMARY KEY REFERENCES jobs(id),
    status      TEXT NOT NULL DEFAULT 'saved',
    applied_at  TEXT,
    notes       TEXT,
    created_at  TEXT DEFAULT (datetime('now')),
    updated_at  TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS resumes (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id        TEXT REFERENCES jobs(id),
    filename      TEXT NOT NULL,
    tailored_json TEXT,
    jd            TEXT,
    doc_type      TEXT DEFAULT 'resume',
    generated_at  TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS career_pages (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    company_name    TEXT NOT NULL,
    url             TEXT NOT NULL UNIQUE,
    created_at      TEXT DEFAULT (datetime('now')),
    last_scraped_at TEXT
  );
`);

// Migrations for existing databases
try { db.exec(`ALTER TABLE resumes ADD COLUMN jd TEXT`); } catch {}
try { db.exec(`ALTER TABLE resumes ADD COLUMN doc_type TEXT DEFAULT 'resume'`); } catch {}

export type PipelineStatus = 'saved' | 'applied' | 'screening' | 'interview' | 'offer' | 'rejected' | 'ghosted';

export interface CareerPage {
  id: number;
  company_name: string;
  url: string;
  created_at: string;
  last_scraped_at: string | null;
}

export interface PipelineJob {
  id: string;
  title: string;
  company: string;
  location: string;
  job_url: string;
  site: string;
  status: PipelineStatus;
  applied_at: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  resume_filename: string | null;
  resume_generated_at: string | null;
}

// ── Prepared statements ───────────────────────────────────────────────────────

const stmtInsert = db.prepare(`
  INSERT OR IGNORE INTO jobs
    (id, title, company, location, min_salary, max_salary, currency, salary_interval, job_url, description, site, is_remote, posted_date)
  VALUES
    (@id, @title, @company, @location, @min_salary, @max_salary, @currency, @salary_interval, @job_url, @description, @site, @is_remote, @posted_date)
`);

const stmtUpsertPipeline = db.prepare(`
  INSERT INTO pipeline (job_id, status) VALUES (@job_id, @status)
  ON CONFLICT(job_id) DO UPDATE SET
    status     = excluded.status,
    applied_at = CASE WHEN excluded.status = 'applied' AND applied_at IS NULL THEN datetime('now') ELSE applied_at END,
    updated_at = datetime('now')
`);

const stmtSetNotes = db.prepare(`
  INSERT INTO pipeline (job_id, status, notes) VALUES (@job_id, 'saved', @notes)
  ON CONFLICT(job_id) DO UPDATE SET notes = @notes, updated_at = datetime('now')
`);

const stmtGetPipeline = db.prepare(`
  SELECT j.id, j.title, j.company, j.location, j.job_url, j.site,
         p.status, p.applied_at, p.notes, p.created_at, p.updated_at,
         r.filename AS resume_filename, r.generated_at AS resume_generated_at
  FROM pipeline p
  JOIN jobs j ON j.id = p.job_id
  LEFT JOIN resumes r ON r.job_id = p.job_id
    AND r.id = (SELECT MAX(id) FROM resumes WHERE job_id = p.job_id)
  ORDER BY p.updated_at DESC
`);

const stmtInsertResume = db.prepare(`
  INSERT INTO resumes (job_id, filename, tailored_json, jd, doc_type) VALUES (?, ?, ?, ?, ?)
`);

// ── Exports ───────────────────────────────────────────────────────────────────

export function saveJobs(jobs: JobPost[]): number {
  const insertAll = db.transaction((jobs: JobPost[]) => {
    let count = 0;
    for (const j of jobs) {
      const r = stmtInsert.run({
        id:               String(j.id),
        title:            j.title ?? '',
        company:          j.company ?? '',
        location:         [j.location?.city, j.location?.state].filter(Boolean).join(', ') || j.location?.country || '',
        min_salary:       j.salary?.min ?? null,
        max_salary:       j.salary?.max ?? null,
        currency:         j.salary?.currency ?? null,
        salary_interval:  j.salary?.interval ?? null,
        job_url:          j.jobUrl ?? '',
        description:      j.description ?? '',
        site:             j.site ?? '',
        is_remote:        j.location?.remote ? 1 : 0,
        posted_date:      j.postedDate ? String(j.postedDate) : null,
      });
      if (r.changes > 0) count++;
    }
    return count;
  });
  return insertAll(jobs);
}

export function setStatus(jobId: string, status: PipelineStatus): void {
  stmtUpsertPipeline.run({ job_id: jobId, status });
}

export function setNotes(jobId: string, notes: string): void {
  stmtSetNotes.run({ job_id: jobId, notes });
}

export function getPipeline(): PipelineJob[] {
  return stmtGetPipeline.all() as PipelineJob[];
}

export function saveResume(
  jobId: string | null,
  filename: string,
  tailoredJson: string,
  jd = '',
  docType = 'resume',
): void {
  stmtInsertResume.run(jobId, filename, tailoredJson, jd, docType);
}

// ── Resume history + insights ─────────────────────────────────────────────────

export interface ResumeHistoryEntry {
  id: number;
  filename: string;
  doc_type: string;
  generated_at: string;
  job_id: string | null;
  pipeline_status: string | null;
  target_role: string;
  target_company: string;
  skills_preview: string;   // comma-joined top skills
  top_bullet: string;       // first bullet of most recent role
  jd_snippet: string;       // first 300 chars of JD
}

export function getResumeHistory(): ResumeHistoryEntry[] {
  const rows = db.prepare(`
    SELECT r.id, r.filename, r.doc_type, r.generated_at, r.job_id,
           r.tailored_json, r.jd,
           p.status AS pipeline_status
    FROM resumes r
    LEFT JOIN pipeline p ON p.job_id = r.job_id
    ORDER BY r.generated_at DESC
  `).all() as Array<any>;

  return rows.map(r => {
    let targetRole = '', targetCompany = '', skillsPreview = '', topBullet = '';
    try {
      const c = JSON.parse(r.tailored_json || '{}');
      targetRole    = c.targetRole    ?? '';
      targetCompany = c.targetCompany ?? '';
      const allSkills = Object.values(c.skills ?? {}).flat() as string[];
      skillsPreview = allSkills.slice(0, 6).join(', ');
      topBullet     = c.experience?.[0]?.bullets?.[0] ?? '';
    } catch {}
    return {
      id:              r.id,
      filename:        r.filename,
      doc_type:        r.doc_type || 'resume',
      generated_at:    r.generated_at,
      job_id:          r.job_id,
      pipeline_status: r.pipeline_status ?? null,
      target_role:     targetRole,
      target_company:  targetCompany,
      skills_preview:  skillsPreview,
      top_bullet:      topBullet,
      jd_snippet:      (r.jd ?? '').slice(0, 300),
    };
  });
}

export interface ResumeInsights {
  total: number;
  winning: number;   // screening / interview / offer
  losing: number;    // rejected / ghosted / applied > 14d
  pending: number;
  responseRate: number;
  winningSkills: Array<{ skill: string; count: number }>;
  losingSkills:  Array<{ skill: string; count: number }>;
  winningCompanies: Array<{ company: string; count: number }>;
}

export function getResumeInsights(): ResumeInsights {
  const rows = db.prepare(`
    SELECT r.tailored_json, p.status AS pipeline_status,
           CAST(JULIANDAY('now') - JULIANDAY(r.generated_at) AS INTEGER) AS days_ago
    FROM resumes r
    LEFT JOIN pipeline p ON p.job_id = r.job_id
    WHERE r.tailored_json IS NOT NULL
  `).all() as Array<any>;

  const winning = rows.filter(r => ['screening','interview','offer'].includes(r.pipeline_status));
  const losing  = rows.filter(r =>
    ['rejected','ghosted'].includes(r.pipeline_status) ||
    (r.pipeline_status === 'applied' && (r.days_ago ?? 0) > 14)
  );
  const pending = rows.length - winning.length - losing.length;

  function skillFreq(subset: any[]): Array<{ skill: string; count: number }> {
    const counts: Record<string, number> = {};
    for (const r of subset) {
      try {
        const c = JSON.parse(r.tailored_json);
        for (const skills of Object.values(c.skills ?? {}) as string[][]) {
          for (const s of (Array.isArray(skills) ? skills : [])) {
            counts[s] = (counts[s] ?? 0) + 1;
          }
        }
      } catch {}
    }
    return Object.entries(counts)
      .map(([skill, count]) => ({ skill, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 12);
  }

  function companyFreq(subset: any[]): Array<{ company: string; count: number }> {
    const counts: Record<string, number> = {};
    for (const r of subset) {
      try {
        const c = JSON.parse(r.tailored_json);
        const company = c.targetCompany;
        if (company && company !== 'Unknown') counts[company] = (counts[company] ?? 0) + 1;
      } catch {}
    }
    return Object.entries(counts)
      .map(([company, count]) => ({ company, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);
  }

  return {
    total:            rows.length,
    winning:          winning.length,
    losing:           losing.length,
    pending:          pending,
    responseRate:     rows.length > 0 ? Math.round(winning.length / rows.length * 100) : 0,
    winningSkills:    skillFreq(winning),
    losingSkills:     skillFreq(losing),
    winningCompanies: companyFreq(winning),
  };
}

/** Returns status for each jobId that is already in the pipeline. */
export function getPipelineStatuses(jobIds: string[]): Record<string, PipelineStatus> {
  if (jobIds.length === 0) return {};
  const placeholders = jobIds.map(() => '?').join(',');
  const rows = db.prepare(
    `SELECT job_id, status FROM pipeline WHERE job_id IN (${placeholders})`
  ).all(...jobIds) as Array<{ job_id: string; status: PipelineStatus }>;
  return Object.fromEntries(rows.map(r => [r.job_id, r.status]));
}

// ── Manual jobs ───────────────────────────────────────────────────────────────

export function addManualJob(data: {
  company: string;
  title: string;
  jobUrl?: string;
  location?: string;
  status: PipelineStatus;
  appliedAt?: string;
}): void {
  const id = `manual-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  stmtInsert.run({
    id,
    title: data.title,
    company: data.company,
    location: data.location ?? '',
    min_salary: null,
    max_salary: null,
    currency: null,
    salary_interval: null,
    job_url: data.jobUrl ?? '',
    description: '',
    site: 'manual',
    is_remote: 0,
    posted_date: null,
  });
  const appliedAt = data.status === 'applied'
    ? (data.appliedAt || new Date().toISOString())
    : null;
  db.prepare(`
    INSERT INTO pipeline (job_id, status, applied_at)
    VALUES (?, ?, ?)
    ON CONFLICT(job_id) DO UPDATE SET
      status = excluded.status,
      applied_at = COALESCE(excluded.applied_at, applied_at),
      updated_at = datetime('now')
  `).run(id, data.status, appliedAt);
}

// ── Dashboard stats ───────────────────────────────────────────────────────────

export interface DashboardStats {
  statusCounts: Record<string, number>;
  total: number;
  active: number;
  responseRate: number;
  avgDaysToResponse: number | null;
  weeklyApplications: Array<{ week: string; count: number }>;
}

export function getDashboardStats(): DashboardStats {
  const statusRows = db.prepare(
    `SELECT status, COUNT(*) as count FROM pipeline GROUP BY status`
  ).all() as Array<{ status: string; count: number }>;

  const statusCounts: Record<string, number> = Object.fromEntries(
    statusRows.map(r => [r.status, r.count])
  );
  const total = statusRows.reduce((s, r) => s + r.count, 0);

  const applied   = statusCounts['applied']   ?? 0;
  const screening = statusCounts['screening'] ?? 0;
  const interview = statusCounts['interview'] ?? 0;
  const offer     = statusCounts['offer']     ?? 0;
  const rejected  = statusCounts['rejected']  ?? 0;
  const ghosted   = statusCounts['ghosted']   ?? 0;
  const saved     = statusCounts['saved']     ?? 0;

  const totalApplied = applied + screening + interview + offer + rejected + ghosted;
  const responded    = screening + interview + offer + rejected;
  const responseRate = totalApplied > 0 ? Math.round(responded / totalApplied * 100) : 0;
  const active       = saved + applied + screening + interview + offer;

  const weeklyRows = db.prepare(`
    SELECT strftime('%Y-W%W', COALESCE(applied_at, created_at)) as week,
           COUNT(*) as count
    FROM pipeline
    WHERE COALESCE(applied_at, created_at) >= datetime('now', '-56 days')
    GROUP BY week ORDER BY week
  `).all() as Array<{ week: string; count: number }>;

  const avgRow = db.prepare(`
    SELECT AVG(JULIANDAY(updated_at) - JULIANDAY(COALESCE(applied_at, created_at))) as avg_days
    FROM pipeline
    WHERE status IN ('screening', 'interview', 'offer', 'rejected') AND applied_at IS NOT NULL
  `).get() as { avg_days: number | null };

  return {
    statusCounts,
    total,
    active,
    responseRate,
    avgDaysToResponse: avgRow?.avg_days != null ? Math.round(avgRow.avg_days) : null,
    weeklyApplications: weeklyRows,
  };
}

// ── Career pages ──────────────────────────────────────────────────────────────

const stmtAddCareerPage = db.prepare(`
  INSERT OR IGNORE INTO career_pages (company_name, url) VALUES (?, ?)
`);
const stmtGetCareerPages = db.prepare(`SELECT * FROM career_pages ORDER BY company_name`);
const stmtDeleteCareerPage = db.prepare(`DELETE FROM career_pages WHERE id = ?`);
const stmtCareerScraped = db.prepare(`UPDATE career_pages SET last_scraped_at = datetime('now') WHERE id = ?`);

const stmtInsertCareer = db.prepare(`
  INSERT OR REPLACE INTO jobs
    (id, title, company, location, min_salary, max_salary, currency, salary_interval, job_url, description, site, is_remote, posted_date)
  VALUES
    (@id, @title, @company, @location, NULL, NULL, NULL, NULL, @job_url, @description, 'career_page', 0, NULL)
`);

export function addCareerPage(companyName: string, url: string): void {
  stmtAddCareerPage.run(companyName, url);
}

export function getCareerPages(): CareerPage[] {
  return stmtGetCareerPages.all() as CareerPage[];
}

export function deleteCareerPage(id: number): void {
  stmtDeleteCareerPage.run(id);
}

export function markCareerPageScraped(id: number): void {
  stmtCareerScraped.run(id);
}

export function saveCareerJobs(jobs: CareerJob[]): number {
  const insertAll = db.transaction((jobs: CareerJob[]) => {
    let count = 0;
    for (const j of jobs) {
      const r = stmtInsertCareer.run({
        id: j.id,
        title: j.title,
        company: j.company,
        location: j.location,
        job_url: j.jobUrl,
        description: j.description,
      });
      if (r.changes > 0) count++;
    }
    return count;
  });
  return insertAll(jobs);
}

export function getCareerJobs(): Array<{
  id: string; title: string; company: string; location: string;
  job_url: string; description: string; scraped_at: string;
}> {
  return db.prepare(
    `SELECT id, title, company, location, job_url, description, scraped_at
     FROM jobs WHERE site = 'career_page' ORDER BY company, title`
  ).all() as any;
}

const SKILLS = [
  'Node.js','TypeScript','JavaScript','Python','Go','Java','C#','Rust','Ruby','PHP','Kotlin','Swift',
  'React','Vue','Angular','Next.js','Svelte','Astro',
  'AWS','GCP','Azure','Docker','Kubernetes','Terraform','CI/CD','GitHub Actions',
  'MongoDB','PostgreSQL','MySQL','Redis','DynamoDB','Elasticsearch','Kafka','RabbitMQ',
  'REST API','GraphQL','gRPC','Microservices','Event-driven',
  'LangChain','OpenAI','Claude','RAG','LLM','Machine Learning','PyTorch','TensorFlow',
  'Stripe','Shopify','Twilio',
];

export function getSkillsFrequency(): Array<{ skill: string; count: number }> {
  const rows = db.prepare(
    `SELECT description FROM jobs WHERE description IS NOT NULL AND description != ''`
  ).all() as Array<{ description: string }>;

  const counts: Record<string, number> = {};
  for (const { description } of rows) {
    const text = description.replace(/<[^>]+>/g, ' ').toLowerCase();
    for (const skill of SKILLS) {
      const pattern = skill.toLowerCase().replace(/[.+]/g, s => '\\' + s);
      if (new RegExp(`\\b${pattern}\\b`).test(text)) {
        counts[skill] = (counts[skill] ?? 0) + 1;
      }
    }
  }

  return Object.entries(counts)
    .map(([skill, count]) => ({ skill, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 20);
}
