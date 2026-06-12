import PDFDocument from 'pdfkit';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FONTS = join(__dirname, '..', 'fonts');

export interface ResumeData {
  name: string;
  email: string;
  phone: string;
  location: string;
  linkedin?: string;
  github?: string;
  website?: string;
  summary: string;
  experience: Array<{
    company: string;
    title: string;
    location: string;
    from: string;
    to: string;
    bullets: string[];
  }>;
  education: Array<{
    institution: string;
    degree: string;
    year?: string;
    gpa?: string;
  }>;
  skills: Record<string, string[]>;
  awards?: string[];
  languages?: string[];
  projects?: Array<{ name: string; description: string; link?: string }>;
}

export interface TailoredContent {
  targetRole: string;
  targetCompany?: string;
  summary: string;
  experience: ResumeData['experience'];
  skills: Record<string, string[]>;
  education: ResumeData['education'];
  projects?: ResumeData['projects'];
}

// ── Page geometry ─────────────────────────────────────────────────────────────
const MARGIN    = 36;
const PAGE_W    = 612;
const PAGE_H    = 792;
const CONTENT_W = PAGE_W - MARGIN * 2;
const COL_GAP   = 16;
const LEFT_W    = Math.floor(CONTENT_W * 0.34) - COL_GAP / 2;
const RIGHT_W   = CONTENT_W - LEFT_W - COL_GAP;
const LEFT_X    = MARGIN;
const RIGHT_X   = MARGIN + LEFT_W + COL_GAP;

// ── Deedy colour palette ──────────────────────────────────────────────────────
const C = {
  dark:    '#2b2b2b',
  section: '#6A6A6A',
  meta:    '#888888',
  body:    '#333333',
  rule:    '#CCCCCC',
  link:    '#4A7FC1',
};

function sectionHead(
  doc: PDFKit.PDFDocument,
  title: string,
  x: number, y: number, width: number,
): number {
  doc.font('Lato-Light').fontSize(14).fillColor(C.section)
     .text(title.toUpperCase(), x, y, { width, lineBreak: false });
  const lineY = y + 20;
  doc.moveTo(x, lineY).lineTo(x + width, lineY)
     .strokeColor(C.rule).lineWidth(0.5).stroke();
  return lineY + 9;
}

/**
 * Renders the full resume into `doc` with `g` pts of extra spacing distributed
 * proportionally across section gaps, inter-job gaps, and between bullets.
 * Returns the final Y positions of each column so the caller can measure slack.
 */
function doRender(
  doc: PDFKit.PDFDocument,
  base: ResumeData,
  content: TailoredContent,
  g: number,
): { lY: number; rY: number } {
  doc.registerFont('Lato-Light', join(FONTS, 'Lato-Light.ttf'));
  doc.registerFont('Lato',       join(FONTS, 'Lato-Regular.ttf'));
  doc.registerFont('Lato-Bold',  join(FONTS, 'Lato-Bold.ttf'));

  // ── HEADER ────────────────────────────────────────────────────────────────
  const parts     = base.name.trim().split(/\s+/);
  const firstName = parts.slice(0, -1).join(' ');
  const lastName  = parts[parts.length - 1];

  doc.font('Lato-Light').fontSize(36);
  const firstW = doc.widthOfString(firstName + ' ');
  doc.font('Lato-Bold').fontSize(36);
  const lastW  = doc.widthOfString(lastName);
  const nameX  = (PAGE_W - firstW - lastW) / 2;
  const nameY  = MARGIN;

  doc.font('Lato-Light').fontSize(36).fillColor(C.dark)
     .text(firstName + ' ', nameX, nameY, { lineBreak: false });
  doc.font('Lato-Bold').fontSize(36).fillColor(C.dark)
     .text(lastName, nameX + firstW, nameY, { lineBreak: false });

  const contactY = nameY + 46;
  const contacts = [base.email, base.phone, base.location]
    .filter(Boolean).join('  |  ');
  doc.font('Lato').fontSize(10).fillColor(C.meta)
     .text(contacts, MARGIN, contactY, { width: CONTENT_W, align: 'center' });

  const ruleY = contactY + 18;
  doc.moveTo(MARGIN, ruleY).lineTo(PAGE_W - MARGIN, ruleY)
     .strokeColor(C.rule).lineWidth(0.5).stroke();

  // gap unit applied once at top of columns
  let lY = ruleY + 14 + g;
  let rY = lY;

  // ── LEFT COLUMN ───────────────────────────────────────────────────────────

  // Shorten URLs to just the path so they don't wrap in the narrow left column
  function shortUrl(url: string): string {
    return url.replace(/^https?:\/\/(www\.)?/, '');
  }
  const linkEntries: [string, string][] = [
    ...(base.website  ? [['Website',  shortUrl(base.website)]  as [string, string]] : []),
    ...(base.linkedin ? [['LinkedIn', shortUrl(base.linkedin)] as [string, string]] : []),
    ...(base.github   ? [['Github',   shortUrl(base.github)]   as [string, string]] : []),
  ];

  // Education
  lY = sectionHead(doc, 'Education', LEFT_X, lY, LEFT_W);
  content.education.forEach((edu, i) => {
    doc.font('Lato-Bold').fontSize(10).fillColor(C.body)
       .text(edu.institution.toUpperCase(), LEFT_X, lY, { width: LEFT_W });
    lY = doc.y;
    doc.font('Lato').fontSize(9.5).fillColor(C.body)
       .text(edu.degree, LEFT_X, lY, { width: LEFT_W });
    lY = doc.y;
    const locLine = edu.year ? `${edu.year}  |  ${base.location}` : base.location;
    doc.font('Lato').fontSize(8.5).fillColor(C.meta)
       .text(locLine, LEFT_X, lY, { width: LEFT_W });
    lY = doc.y;
    if (edu.gpa) {
      doc.font('Lato').fontSize(8.5).fillColor(C.meta)
         .text(`GPA: ${edu.gpa}`, LEFT_X, lY, { width: LEFT_W });
      lY = doc.y;
    }
    const isLast = i === content.education.length - 1;
    lY += isLast ? 6 : 8 + g * 0.5;
  });
  lY += g; // gap: 1.0 after Education section

  // Links
  lY = sectionHead(doc, 'Links', LEFT_X, lY, LEFT_W);
  for (const [label, value] of linkEntries) {
    doc.font('Lato').fontSize(9.5).fillColor(C.meta)
       .text(`${label}:// `, LEFT_X, lY, { continued: true, width: LEFT_W });
    doc.font('Lato-Bold').fillColor(C.link)
       .text(value, { width: LEFT_W });
    lY = doc.y + 2;
  }
  lY += 6 + g; // gap: 1.0 after Links section

  // Skills
  lY = sectionHead(doc, 'Skills', LEFT_X, lY, LEFT_W);
  const skills = content.skills ?? base.skills;
  const skillEntries = Object.entries(skills);
  skillEntries.forEach(([cat, items], i) => {
    const label = cat.toUpperCase();
    const value  = Array.isArray(items) ? items.join(' • ') : String(items);
    doc.font('Lato-Bold').fontSize(9.5).fillColor(C.body)
       .text(label, LEFT_X, lY, { width: LEFT_W });
    lY = doc.y;
    doc.font('Lato').fontSize(9.5).fillColor(C.body)
       .text(value, LEFT_X, lY, { width: LEFT_W });
    const isLast = i === skillEntries.length - 1;
    lY = doc.y + (isLast ? 0 : 5 + g * 0.3);
  });

  // Awards
  if (base.awards?.length) {
    lY += g;
    lY = sectionHead(doc, 'Awards', LEFT_X, lY, LEFT_W);
    base.awards.forEach((award, i) => {
      doc.font('Lato').fontSize(9.5).fillColor(C.body)
         .text(`• ${award}`, LEFT_X, lY, { width: LEFT_W, lineGap: 1 });
      const isLast = i === base.awards!.length - 1;
      lY = doc.y + (isLast ? 0 : 4 + g * 0.2);
    });
  }

  // Languages
  if (base.languages?.length) {
    lY += g;
    lY = sectionHead(doc, 'Languages', LEFT_X, lY, LEFT_W);
    doc.font('Lato').fontSize(9.5).fillColor(C.body)
       .text(base.languages.join(' • '), LEFT_X, lY, { width: LEFT_W });
    lY = doc.y;
  }

  // ── RIGHT COLUMN ──────────────────────────────────────────────────────────

  // Summary: use tailored version if Claude wrote one, else fall back to base
  const summary = content.summary?.trim() || base.summary?.trim();
  if (summary) {
    rY = sectionHead(doc, 'Summary', RIGHT_X, rY, RIGHT_W);
    doc.font('Lato').fontSize(10.5).fillColor(C.body)
       .text(summary, RIGHT_X, rY, { width: RIGHT_W, lineGap: 2 });
    rY = doc.y + 8 + g;
  }

  // Experience
  rY = sectionHead(doc, 'Experience', RIGHT_X, rY, RIGHT_W);
  content.experience.forEach((job, ji) => {
    doc.font('Lato-Bold').fontSize(11).fillColor(C.body)
       .text(job.company.toUpperCase(), RIGHT_X, rY, { continued: true });
    doc.font('Lato').fontSize(10.5).fillColor(C.meta)
       .text(`  |  ${job.title}`, { width: RIGHT_W });
    rY = doc.y;

    const metaLine = `${job.from} – ${job.to}  |  ${job.location}`;
    doc.font('Lato').fontSize(9.5).fillColor(C.meta)
       .text(metaLine, RIGHT_X, rY, { width: RIGHT_W });
    rY = doc.y + 4;

    job.bullets.forEach((bullet, bi) => {
      doc.font('Lato').fontSize(10.5).fillColor(C.body)
         .text(`•  ${bullet}`, RIGHT_X + 8, rY, { width: RIGHT_W - 8, lineGap: 2 });
      const isLastBullet = bi === job.bullets.length - 1;
      rY = doc.y + (isLastBullet ? 2 : 2 + g * 0.2); // gap: 0.2 between bullets
    });

    const isLastJob = ji === content.experience.length - 1;
    rY += isLastJob ? 0 : 10 + g; // gap: 1.0 between jobs, nothing after last
  });

  // Projects
  if (content.projects?.length) {
    rY += 8 + g * 0.5;
    rY = sectionHead(doc, 'Projects', RIGHT_X, rY, RIGHT_W);
    content.projects.forEach((proj, pi) => {
      doc.font('Lato-Bold').fontSize(10.5).fillColor(C.body)
         .text(proj.name.toUpperCase(), RIGHT_X, rY, { continued: true });
      doc.font('Lato').fontSize(10.5).fillColor(C.meta)
         .text(`  |  ${proj.description}`, { width: RIGHT_W });
      rY = doc.y;
      if (proj.link) {
        doc.font('Lato').fontSize(9).fillColor(C.link)
           .text(proj.link, RIGHT_X, rY, { width: RIGHT_W });
        rY = doc.y;
      }
      const isLast = pi === content.projects!.length - 1;
      rY += isLast ? 0 : 8 + g * 0.5;
    });
  }

  return { lY, rY };
}

export interface CoverLetterContent {
  targetRole: string;
  targetCompany?: string;
  hiringManagerName?: string;
  paragraphs: string[];
}

/**
 * Cover letter: letter-format single-page PDF.
 */
export function buildCoverLetterPdf(base: ResumeData, content: CoverLetterContent): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'LETTER',
      margins: { top: MARGIN, bottom: MARGIN, left: MARGIN, right: MARGIN },
      info: { Title: `${base.name} — Cover Letter`, Author: base.name },
    } as any);

    const chunks: Buffer[] = [];
    doc.on('data', (d: Buffer) => chunks.push(d));
    doc.on('end',  () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.registerFont('Lato-Light', join(FONTS, 'Lato-Light.ttf'));
    doc.registerFont('Lato',       join(FONTS, 'Lato-Regular.ttf'));
    doc.registerFont('Lato-Bold',  join(FONTS, 'Lato-Bold.ttf'));

    let y = MARGIN;

    // ── HEADER ──────────────────────────────────────────────────────────────
    const parts     = base.name.trim().split(/\s+/);
    const firstName = parts.slice(0, -1).join(' ');
    const lastName  = parts[parts.length - 1];

    doc.font('Lato-Light').fontSize(28);
    const firstW = doc.widthOfString(firstName + ' ');
    doc.font('Lato-Bold').fontSize(28);
    const lastW = doc.widthOfString(lastName);
    const nameX = (PAGE_W - firstW - lastW) / 2;

    doc.font('Lato-Light').fontSize(28).fillColor(C.dark)
       .text(firstName + ' ', nameX, y, { lineBreak: false });
    doc.font('Lato-Bold').fontSize(28).fillColor(C.dark)
       .text(lastName, nameX + firstW, y, { lineBreak: false });
    y += 38;

    const contacts = [
      base.email, base.phone, base.location,
      base.linkedin ? base.linkedin.replace(/^https?:\/\/(www\.)?/, '') : null,
    ].filter(Boolean).join('  |  ');

    doc.font('Lato').fontSize(9.5).fillColor(C.meta)
       .text(contacts, MARGIN, y, { width: CONTENT_W, align: 'center' });
    y = doc.y + 8;
    doc.moveTo(MARGIN, y).lineTo(MARGIN + CONTENT_W, y)
       .strokeColor(C.rule).lineWidth(0.5).stroke();
    y += 20;

    // ── DATE ────────────────────────────────────────────────────────────────
    const today = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    doc.font('Lato').fontSize(10.5).fillColor(C.body)
       .text(today, MARGIN, y, { width: CONTENT_W });
    y = doc.y + 18;

    // ── RECIPIENT ────────────────────────────────────────────────────────────
    const greeting = content.hiringManagerName
      ? `Dear ${content.hiringManagerName},`
      : 'Dear Hiring Manager,';
    doc.font('Lato').fontSize(10.5).fillColor(C.body)
       .text(greeting, MARGIN, y, { width: CONTENT_W });
    y = doc.y + 14;

    // ── BODY PARAGRAPHS ──────────────────────────────────────────────────────
    content.paragraphs.forEach(para => {
      doc.font('Lato').fontSize(10.5).fillColor(C.body)
         .text(para, MARGIN, y, { width: CONTENT_W, lineGap: 2, align: 'justify' });
      y = doc.y + 12;
    });

    // ── SIGN-OFF ─────────────────────────────────────────────────────────────
    y += 4;
    doc.font('Lato').fontSize(10.5).fillColor(C.body)
       .text('Sincerely,', MARGIN, y, { width: CONTENT_W });
    y = doc.y + 30;
    doc.font('Lato-Bold').fontSize(10.5).fillColor(C.dark)
       .text(base.name, MARGIN, y, { width: CONTENT_W });

    doc.end();
  });
}

export function buildPdf(base: ResumeData, content: TailoredContent): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const docOpts = {
      size: 'LETTER',
      margins: { top: MARGIN, bottom: MARGIN, left: MARGIN, right: MARGIN },
      info: { Title: `${base.name} — Resume`, Author: base.name },
    } as const;

    // Pass 1: render to /dev/null to measure how far content reaches
    const measure = new PDFDocument(docOpts);
    measure.on('data', () => {});
    measure.on('error', () => {});
    const { lY: lY0, rY: rY0 } = doRender(measure, base, content, 0);
    measure.end();

    // Distribute remaining page space proportionally across gap positions
    const maxY = Math.max(lY0, rY0);
    const slack = Math.max(0, PAGE_H - MARGIN - maxY);

    const nEdu        = content.education.length;
    const nSkills     = Object.keys(content.skills ?? base.skills).length;
    const nJobs       = content.experience.length;
    const nBulletGaps = content.experience.reduce((s, j) => s + Math.max(0, j.bullets.length - 1), 0);
    const nProjects   = content.projects?.length ?? 0;
    const nAwards     = base.awards?.length ?? 0;
    const hasLangs    = (base.languages?.length ?? 0) > 0;

    const hasSummary = !!(content.summary?.trim() || base.summary?.trim());
    const gapUnits =
      1 +                                   // columns start
      1 +                                   // after Education section
      1 +                                   // after Links section
      Math.max(0, nEdu - 1) * 0.5 +         // between education entries
      Math.max(0, nSkills - 1) * 0.3 +      // between skill categories
      Math.max(0, nJobs - 1) * 1 +          // between jobs
      nBulletGaps * 0.2 +                   // between bullets within jobs
      (hasSummary ? 1 : 0) +                // after Summary section
      (nProjects > 0 ? 0.5 : 0) +           // before Projects section
      (nAwards > 0 ? 1 : 0) +               // before Awards section
      Math.max(0, nAwards - 1) * 0.2 +      // between awards
      (hasLangs ? 1 : 0);                   // before Languages section

    const g = gapUnits > 0 ? Math.min(slack / gapUnits, 50) : 0;

    // Pass 2: real render with computed gap unit
    const doc = new PDFDocument(docOpts);
    const chunks: Buffer[] = [];
    doc.on('data', (d: Buffer) => chunks.push(d));
    doc.on('end',  () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doRender(doc, base, content, g);
    doc.end();
  });
}
