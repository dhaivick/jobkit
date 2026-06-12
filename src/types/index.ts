export enum JobBoard {
  INDEED = 'indeed',
  LINKEDIN = 'linkedin',
  GLASSDOOR = 'glassdoor',
  GOOGLE = 'google',
  ZIPRECRUITER = 'ziprecruiter',
  BAYT = 'bayt',
  NAUKRI = 'naukri',
  BDJOBS = 'bdjobs',
}

export enum Country {
  USA = 'usa',
  CANADA = 'ca',
  UK = 'uk',
  AUSTRALIA = 'au',
  GERMANY = 'de',
  FRANCE = 'fr',
  INDIA = 'in',
  UNITED_ARAB_EMIRATES = 'ae',
}

export enum JobType {
  FULLTIME = 'fulltime',
  PARTTIME = 'parttime',
  CONTRACT = 'contract',
  TEMPORARY = 'temporary',
  INTERNSHIP = 'internship',
  VOLUNTEER = 'volunteer',
}

export enum DescriptionFormat {
  MARKDOWN = 'markdown',
  HTML = 'html',
  PLAIN = 'plain',
}

export enum CompensationInterval {
  YEARLY = 'yearly',
  HOURLY = 'hourly',
  DAILY = 'daily',
  WEEKLY = 'weekly',
}

export interface Location {
  city?: string;
  state?: string;
  country: string;
  remote: boolean;
}

export interface Salary {
  min?: number;
  max?: number;
  currency: string;
  interval: CompensationInterval;
}

export interface JobPost {
  id: string;
  title: string;
  company: string;
  description: string;
  descriptionHtml?: string;
  location: Location;
  salary?: Salary;
  jobType?: JobType;
  jobUrl: string;
  site: JobBoard;
  postedDate?: Date;
  externalId?: string;
}

export interface JobSearchOptions {
  sites?: JobBoard[];
  searchTerm?: string;
  location?: string;
  distance?: number;
  resultsWanted?: number;
  jobType?: JobType;
  isRemote?: boolean;
  hoursOld?: number;
  easyApply?: boolean;
  proxies?: string[];
  userAgent?: string;
  descriptionFormat?: DescriptionFormat;
  offset?: number;
  country?: Country;
  timeout?: number;
  enforceAnnualSalary?: boolean;
  verbose?: boolean;
}

export interface ScraperConfig {
  proxies?: string[];
  userAgent?: string;
  timeout?: number;
  retries?: number;
  verbose?: boolean;
}

export interface JobResponse {
  jobs: JobPost[];
  metadata?: {
    total: number;
    scrapedAt: Date;
    source: string;
  };
}

export interface ProxyConfig {
  protocol: 'http' | 'https' | 'socks5';
  host: string;
  port: number;
  auth?: {
    username: string;
    password: string;
  };
}
