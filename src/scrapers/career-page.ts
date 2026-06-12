import axios from 'axios';
import * as cheerio from 'cheerio';

export interface CareerJob {
  id: string;
  title: string;
  company: string;
  jobUrl: string;
  location: string;
  description: string;
}

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

function ghSlug(url: string): string | null {
  const m = url.match(/boards\.greenhouse\.io\/([^/?#]+)/);
  return m ? m[1] : null;
}

function lvSlug(url: string): string | null {
  const m = url.match(/jobs\.lever\.co\/([^/?#]+)/);
  return m ? m[1] : null;
}

async function scrapeGreenhouse(slug: string, company: string): Promise<CareerJob[]> {
  const { data } = await axios.get(
    `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`,
    { headers: { 'User-Agent': UA }, timeout: 10000 }
  );
  return (data.jobs || []).map((j: any) => ({
    id: `gh-${j.id}`,
    title: j.title,
    company,
    jobUrl: j.absolute_url,
    location: j.location?.name || '',
    description: j.content || '',
  }));
}

async function scrapeLever(slug: string, company: string): Promise<CareerJob[]> {
  const { data } = await axios.get(
    `https://api.lever.co/v0/postings/${slug}?mode=json`,
    { headers: { 'User-Agent': UA }, timeout: 10000 }
  );
  return (data || []).map((j: any) => ({
    id: `lv-${j.id}`,
    title: j.text,
    company,
    jobUrl: j.hostedUrl,
    location: j.categories?.location || j.categories?.allLocations?.[0] || '',
    description: j.descriptionPlain || '',
  }));
}

// Paths that strongly indicate a job detail page
const JOB_PATH = /\/(jobs?|careers?|positions?|openings?|vacancies|postings?|roles?)\//i;
const SKIP_TEXT = /^(about|contact|home|team|culture|benefits|perks|diversity|blog|press|news|learn more|view all|see all|apply now|read more|back|next|previous|menu|search)$/i;

async function scrapeGeneric(pageUrl: string, company: string): Promise<CareerJob[]> {
  const { data: html } = await axios.get(pageUrl, {
    headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' },
    timeout: 15000,
  });

  const $ = cheerio.load(html);
  const base = new URL(pageUrl);
  const jobs: CareerJob[] = [];
  const seen = new Set<string>();

  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') || '';
    const text = $(el).text().trim().replace(/\s+/g, ' ');

    let absUrl: string;
    try { absUrl = new URL(href, base.origin).href; } catch { return; }

    if (!JOB_PATH.test(absUrl)) return;
    if (seen.has(absUrl)) return;
    if (SKIP_TEXT.test(text)) return;
    if (text.length < 4 || text.length > 120) return;
    if (/^\d+$/.test(text)) return;

    seen.add(absUrl);
    jobs.push({
      id: `cp-${Buffer.from(absUrl).toString('base64').replace(/[+/=]/g, '').slice(0, 24)}`,
      title: text,
      company,
      jobUrl: absUrl,
      location: '',
      description: '',
    });
  });

  return jobs;
}

export async function scrapeCareerPage(url: string, company: string): Promise<CareerJob[]> {
  const gh = ghSlug(url);
  if (gh) return scrapeGreenhouse(gh, company);

  const lv = lvSlug(url);
  if (lv) return scrapeLever(lv, company);

  return scrapeGeneric(url, company);
}
