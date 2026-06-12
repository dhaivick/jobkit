import { JobBoard, JobSearchOptions, JobPost, JobResponse } from '../types/index.js';
import { HttpClient } from '../utils/http-client.js';
import { getLogger } from '../logger.js';

export abstract class BaseScraper {
  protected site: JobBoard;
  protected httpClient: HttpClient;
  protected logger = getLogger(this.constructor.name);
  protected defaultTimeout: number = 30000;

  constructor(
    site: JobBoard,
    userAgent?: string,
    proxies?: string[],
    timeout?: number
  ) {
    this.site = site;
    this.httpClient = new HttpClient(userAgent, proxies, timeout || this.defaultTimeout);
  }

  abstract scrape(
    options: JobSearchOptions
  ): Promise<JobResponse>;

  protected createJobResponse(jobs: JobPost[]): JobResponse {
    return {
      jobs,
      metadata: {
        total: jobs.length,
        scrapedAt: new Date(),
        source: this.site,
      },
    };
  }

  protected generateJobId(site: JobBoard, externalId: string): string {
    return `${site}_${externalId}`;
  }

  protected normalizeJobType(jobType: string | null | undefined): string {
    if (!jobType) return 'fulltime';
    return jobType.toLowerCase().trim();
  }
}
