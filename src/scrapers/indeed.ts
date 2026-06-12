import { BaseScraper } from './base-scraper.js';
import {
  JobBoard,
  JobSearchOptions,
  JobPost,
  JobResponse,
  Country,
} from '../types/index.js';
import { extractSalary, normalizeText } from '../utils/text-processor.js';
import { parseHtml } from '../utils/html-parser.js';

const INDIA_KEYWORDS = ['bengaluru', 'bangalore', 'india', 'mumbai', 'delhi', 'hyderabad', 'pune', 'chennai'];

export class IndeedScraper extends BaseScraper {
  private jobsPerPage = 50;

  constructor(userAgent?: string, proxies?: string[], timeout?: number) {
    super(JobBoard.INDEED, userAgent, proxies, timeout);
  }

  private getBaseUrl(options: JobSearchOptions): string {
    const loc = (options.location || '').toLowerCase();
    if (options.country === Country.INDIA || INDIA_KEYWORDS.some(k => loc.includes(k))) {
      return 'https://in.indeed.com';
    }
    return 'https://www.indeed.com';
  }

  async scrape(options: JobSearchOptions): Promise<JobResponse> {
    try {
      const jobs: JobPost[] = [];
      const offset = options.offset || 0;
      const resultsWanted = options.resultsWanted || 15;
      const startPage = Math.floor(offset / this.jobsPerPage);

      for (let page = startPage; jobs.length < resultsWanted; page++) {
        const pageJobs = await this.scrapePage(options, page);
        if (pageJobs.length === 0) {
          this.logger.info(`No more jobs found on page ${page}`);
          break;
        }
        jobs.push(...pageJobs);
      }

      return this.createJobResponse(jobs.slice(0, resultsWanted));
    } catch (error) {
      this.logger.error('Error scraping Indeed:', error);
      return this.createJobResponse([]);
    }
  }

  private async scrapePage(options: JobSearchOptions, page: number): Promise<JobPost[]> {
    const baseUrl = this.getBaseUrl(options);
    try {
      const params = new URLSearchParams({
        q: options.searchTerm || '',
        sort: 'date',
        start: String(page * this.jobsPerPage),
      });

      if (options.isRemote) {
        // Indeed remote filter: pass "remote" as location
        params.set('l', 'remote');
        params.set('sc', '0kf:attr(DSQF7);');
      } else if (options.location) {
        params.set('l', options.location);
      }

      if (options.jobType) {
        params.append('jt', options.jobType);
      }

      const url = `${baseUrl}/jobs?${params.toString()}`;
      this.logger.debug(`Fetching: ${url}`);

      const html = await this.httpClient.get(url);
      const $ = parseHtml(html);

      const jobs: JobPost[] = [];

      $('div.job_seen_beacon').each((_, element) => {
        const $job = $(element);
        const titleEl = $job.find('h2 a');
        const companyEl = $job.find('[data-company-name]');
        const locationEl = $job.find('[data-job-loc]');
        const snippetEl = $job.find('div.underShelfFooter');

        const title = titleEl.text().trim();
        const company = companyEl.attr('data-company-name') || '';
        const location = locationEl.attr('data-job-loc') || options.location || '';
        const jobUrl = titleEl.attr('href') || '';
        const snippet = snippetEl.text();

        if (title && company && jobUrl) {
          const salary = extractSalary(snippet);
          const isRemote =
            options.isRemote ||
            location.toLowerCase().includes('remote') ||
            title.toLowerCase().includes('remote');

          jobs.push({
            id: this.generateJobId(JobBoard.INDEED, jobUrl),
            title: normalizeText(title),
            company: normalizeText(company),
            description: normalizeText(snippet),
            location: {
              city: location.split(',')[0]?.trim() || '',
              state: location.split(',')[1]?.trim() || '',
              country: options.country || 'USA',
              remote: isRemote,
            },
            salary,
            jobUrl: jobUrl.startsWith('http') ? jobUrl : `${baseUrl}${jobUrl}`,
            site: JobBoard.INDEED,
          });
        }
      });

      this.logger.info(`Found ${jobs.length} jobs on page ${page}`);
      return jobs;
    } catch (error) {
      this.logger.error(`Error scraping page ${page}:`, error);
      return [];
    }
  }
}
