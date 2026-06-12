import { BaseScraper } from './base-scraper.js';
import {
  JobBoard,
  JobSearchOptions,
  JobPost,
  JobResponse,
} from '../types/index.js';
import { normalizeText } from '../utils/text-processor.js';

interface RemotiveJob {
  id: number;
  url: string;
  title: string;
  company_name: string;
  company_logo: string;
  category: string;
  tags: string[];
  job_type: string;
  publication_date: string;
  candidate_required_location: string;
  salary: string;
  description: string;
}

interface RemotiveResponse {
  'job-count': number;
  jobs: RemotiveJob[];
}

// Remotive has a public API (no key required) — great for remote jobs
export class NaukriScraper extends BaseScraper {
  private remotiveUrl = 'https://remotive.com/api/remote-jobs';

  constructor(userAgent?: string, proxies?: string[], timeout?: number) {
    super(JobBoard.NAUKRI, userAgent, proxies, timeout);
  }

  async scrape(options: JobSearchOptions): Promise<JobResponse> {
    try {
      const resultsWanted = options.resultsWanted || 15;
      const params = new URLSearchParams({
        limit: String(Math.min(resultsWanted, 100)),
      });
      if (options.searchTerm) {
        params.set('search', options.searchTerm);
      }

      const url = `${this.remotiveUrl}?${params.toString()}`;
      this.logger.debug(`Fetching Remotive: ${url}`);

      const rawData = await this.httpClient.get(url);
      const data: RemotiveResponse = typeof rawData === 'string' ? JSON.parse(rawData) : rawData as RemotiveResponse;

      const jobs: JobPost[] = data.jobs.slice(0, resultsWanted).map((j) => ({
        id: this.generateJobId(JobBoard.NAUKRI, String(j.id)),
        title: normalizeText(j.title),
        company: normalizeText(j.company_name),
        description: j.description || '',
        location: {
          city: '',
          state: '',
          country: j.candidate_required_location || 'Worldwide',
          remote: true,
        },
        jobUrl: j.url,
        site: JobBoard.NAUKRI,
        postedDate: j.publication_date ? new Date(j.publication_date) : undefined,
      }));

      this.logger.info(`Remotive: found ${jobs.length} remote jobs`);
      return this.createJobResponse(jobs);
    } catch (error) {
      this.logger.error('Error fetching from Remotive:', error);
      return this.createJobResponse([]);
    }
  }
}
