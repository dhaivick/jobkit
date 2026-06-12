import { BaseScraper } from './base-scraper.js';
import {
  JobBoard,
  JobSearchOptions,
  JobPost,
  JobResponse,
} from '../types/index.js';
import { normalizeText } from '../utils/text-processor.js';
import { parseHtml } from '../utils/html-parser.js';

export class LinkedInScraper extends BaseScraper {
  // LinkedIn's guest (unauthenticated) jobs API — no login required
  private guestApiUrl = 'https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search';
  private jobsPerPage = 10;

  constructor(userAgent?: string, proxies?: string[], timeout?: number) {
    super(JobBoard.LINKEDIN, userAgent, proxies, timeout);
  }

  async scrape(options: JobSearchOptions): Promise<JobResponse> {
    try {
      const jobs: JobPost[] = [];
      const resultsWanted = options.resultsWanted || 15;

      for (let page = 0; jobs.length < resultsWanted; page++) {
        const pageJobs = await this.scrapePage(options, page);
        if (pageJobs.length === 0) break;
        jobs.push(...pageJobs);
      }

      return this.createJobResponse(jobs.slice(0, resultsWanted));
    } catch (error) {
      this.logger.error('Error scraping LinkedIn:', error);
      return this.createJobResponse([]);
    }
  }

  private async scrapePage(options: JobSearchOptions, page: number): Promise<JobPost[]> {
    try {
      const params = new URLSearchParams({
        keywords: options.searchTerm || '',
        position: String(page * this.jobsPerPage + 1),
        pageNum: String(page),
        start: String(page * this.jobsPerPage),
      });

      if (options.isRemote) {
        // f_WT=2 = remote work type filter
        params.set('f_WT', '2');
        if (options.location) params.set('location', options.location);
      } else if (options.location) {
        params.set('location', options.location);
      }

      if (options.jobType) {
        const typeMap: Record<string, string> = {
          fulltime: 'F', parttime: 'P', contract: 'C', internship: 'I',
        };
        const code = typeMap[options.jobType];
        if (code) params.set('f_JT', code);
      }

      const url = `${this.guestApiUrl}?${params.toString()}`;
      this.logger.debug(`Fetching LinkedIn: ${url}`);

      const html = await this.httpClient.get(url);
      const $ = parseHtml(html);

      const jobs: JobPost[] = [];

      $('li').each((_, el) => {
        const $card = $(el);
        const $link = $card.find('a.base-card__full-link, a[href*="/jobs/view/"]').first();
        const title = $card.find('h3').first().text().trim();
        const company = $card.find('h4 a').first().text().trim() || $card.find('h4').first().text().trim();
        const location = $card.find('.job-search-card__location').first().text().trim();
        const jobUrl = $link.attr('href')?.split('?')[0] || '';
        const dateAttr = $card.find('time').attr('datetime') || '';
        const entityUrn = $card.find('[data-entity-urn]').attr('data-entity-urn') || '';
        const jobId = entityUrn.split(':').pop() || jobUrl;

        if (title && company && jobUrl) {
          const isRemote =
            options.isRemote ||
            location.toLowerCase().includes('remote') ||
            title.toLowerCase().includes('remote');

          jobs.push({
            id: this.generateJobId(JobBoard.LINKEDIN, jobId),
            title: normalizeText(title),
            company: normalizeText(company),
            description: '',
            location: {
              city: location.split(',')[0]?.trim() || '',
              state: location.split(',')[1]?.trim() || '',
              country: location.split(',')[2]?.trim() || options.country || '',
              remote: isRemote,
            },
            jobUrl,
            site: JobBoard.LINKEDIN,
            postedDate: dateAttr ? new Date(dateAttr) : undefined,
          });
        }
      });

      this.logger.info(`LinkedIn page ${page}: found ${jobs.length} jobs`);
      return jobs;
    } catch (error) {
      this.logger.error(`Error scraping LinkedIn page ${page}:`, error);
      return [];
    }
  }
}
