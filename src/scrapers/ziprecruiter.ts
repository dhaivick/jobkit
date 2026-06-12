import { BaseScraper } from './base-scraper.js';
import {
  JobBoard,
  JobSearchOptions,
  JobPost,
  JobResponse,
} from '../types/index.js';
import { extractSalary, normalizeText } from '../utils/text-processor.js';
import { parseHtml, extractText } from '../utils/html-parser.js';

export class ZipRecruiterScraper extends BaseScraper {
  private baseUrl = 'https://www.ziprecruiter.com';

  constructor(userAgent?: string, proxies?: string[], timeout?: number) {
    super(JobBoard.ZIPRECRUITER, userAgent, proxies, timeout);
  }

  async scrape(options: JobSearchOptions): Promise<JobResponse> {
    try {
      const jobs: JobPost[] = [];
      const resultsWanted = options.resultsWanted || 15;

      for (let page = 0; jobs.length < resultsWanted; page++) {
        const pageJobs = await this.scrapePage(options, page);

        if (pageJobs.length === 0) {
          this.logger.info(`No more jobs found on page ${page}`);
          break;
        }

        jobs.push(...pageJobs);
      }

      return this.createJobResponse(jobs.slice(0, resultsWanted));
    } catch (error) {
      this.logger.error('Error scraping ZipRecruiter:', error);
      return this.createJobResponse([]);
    }
  }

  private async scrapePage(
    options: JobSearchOptions,
    page: number
  ): Promise<JobPost[]> {
    try {
      const params = new URLSearchParams({
        search: options.searchTerm || '',
        location: options.location || '',
        page: String(page + 1),
      });

      const url = `${this.baseUrl}/jobs-search?${params.toString()}`;
      this.logger.debug(`Fetching: ${url}`);

      const html = await this.httpClient.get(url);
      const $ = parseHtml(html);

      const jobs: JobPost[] = [];

      $('div[data-job-id]').each((_, element) => {
        const $job = $(element);
        const titleEl = $job.find('h2 a, a[data-test="jobTitle"]');
        const companyEl = $job.find('[data-test="jobCompany"], .company');
        const locationEl = $job.find('[data-test="jobLocation"], .location');
        const snippetEl = $job.find('.job-snippet, .job_description');

        const title = titleEl.text().trim();
        const company = companyEl.text().trim();
        const location = locationEl.text().trim();
        const jobUrl = titleEl.attr('href') || '';
        const snippet = snippetEl.text().trim();
        const jobId = $job.attr('data-job-id') || '';

        if (title && company && jobUrl) {
          const salary = extractSalary(snippet);

          jobs.push({
            id: this.generateJobId(JobBoard.ZIPRECRUITER, jobId || jobUrl),
            title: normalizeText(title),
            company: normalizeText(company),
            description: normalizeText(snippet),
            location: {
              city: location.split(',')[0]?.trim() || '',
              state: location.split(',')[1]?.trim() || '',
              country: options.country || 'USA',
              remote: options.isRemote || false,
            },
            salary,
            jobUrl: jobUrl.startsWith('http')
              ? jobUrl
              : `${this.baseUrl}${jobUrl}`,
            site: JobBoard.ZIPRECRUITER,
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
