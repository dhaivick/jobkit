import { JobSearchOptions, JobResponse, JobBoard } from './types/index.js';
import { initializeLogger } from './logger.js';
import {
  IndeedScraper,
  LinkedInScraper,
  GlassdoorScraper,
  ZipRecruiterScraper,
  GoogleJobsScraper,
  BaytScraper,
  NaukriScraper,
  BDJobsScraper,
  BaseScraper,
} from './scrapers/index.js';

export * from './types/index.js';
export { getLogger } from './logger.js';

export async function scrapeJobs(
  options: JobSearchOptions
): Promise<JobResponse['jobs']> {
  // Initialize logger if verbose
  if (options.verbose) {
    initializeLogger(true);
  }

  const sites = options.sites || [
    JobBoard.INDEED,
    JobBoard.ZIPRECRUITER,
  ];

  const scrapers = sites.map((site) =>
    createScraper(
      site,
      options.userAgent,
      options.proxies,
      options.timeout
    )
  );

  try {
    // Run scrapers concurrently
    const results = await Promise.allSettled(
      scrapers.map((scraper) => scraper.scrape(options))
    );

    // Aggregate results
    const allJobs: JobResponse['jobs'] = [];
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        allJobs.push(...result.value.jobs);
      } else {
        console.error(`Scraper ${sites[index]} failed:`, result.reason);
      }
    });

    return allJobs;
  } catch (error) {
    console.error('Error during job scraping:', error);
    return [];
  }
}

function createScraper(
  site: JobBoard,
  userAgent?: string,
  proxies?: string[],
  timeout?: number
): BaseScraper {
  switch (site) {
    case JobBoard.INDEED:
      return new IndeedScraper(userAgent, proxies, timeout);
    case JobBoard.LINKEDIN:
      return new LinkedInScraper(userAgent, proxies, timeout);
    case JobBoard.GLASSDOOR:
      return new GlassdoorScraper(userAgent, proxies, timeout);
    case JobBoard.ZIPRECRUITER:
      return new ZipRecruiterScraper(userAgent, proxies, timeout);
    case JobBoard.GOOGLE:
      return new GoogleJobsScraper(userAgent, proxies, timeout);
    case JobBoard.BAYT:
      return new BaytScraper(userAgent, proxies, timeout);
    case JobBoard.NAUKRI:
      return new NaukriScraper(userAgent, proxies, timeout);
    case JobBoard.BDJOBS:
      return new BDJobsScraper(userAgent, proxies, timeout);
    default:
      throw new Error(`Unsupported job board: ${site}`);
  }
}
