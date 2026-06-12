import axios, { AxiosInstance, AxiosRequestConfig } from 'axios';
import { ProxyRotator, formatProxyForAxios } from './proxy.js';
import { getLogger } from '../logger.js';

const logger = getLogger('HttpClient');

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36';

export class HttpClient {
  private client: AxiosInstance;
  private proxyRotator: ProxyRotator;
  private userAgent: string;
  private timeout: number;

  constructor(
    userAgent: string = DEFAULT_USER_AGENT,
    proxyUrls?: string[],
    timeout: number = 30000
  ) {
    this.userAgent = userAgent;
    this.proxyRotator = new ProxyRotator(proxyUrls);
    this.timeout = timeout;

    this.client = axios.create({
      timeout: this.timeout,
    });
    this.client.defaults.headers.common['User-Agent'] = this.userAgent;
    this.client.defaults.headers.common['Accept'] = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
    this.client.defaults.headers.common['Accept-Language'] = 'en-US,en;q=0.5';
    this.client.defaults.headers.common['Accept-Encoding'] = 'gzip, deflate';
    this.client.defaults.headers.common['DNT'] = '1';
    this.client.defaults.headers.common['Connection'] = 'keep-alive';
    this.client.defaults.headers.common['Upgrade-Insecure-Requests'] = '1';

    // Add response interceptor for error logging
    this.client.interceptors.response.use(
      (response) => response,
      (error) => {
        if (error.response) {
          logger.warn(
            `HTTP Error ${error.response.status}: ${error.config.url}`
          );
        } else if (error.code === 'ECONNABORTED') {
          logger.warn(`Request timeout for ${error.config.url}`);
        }
        throw error;
      }
    );
  }

  async get(url: string, config?: AxiosRequestConfig): Promise<string> {
    const proxy = this.proxyRotator.getNextProxy();
    const requestConfig: AxiosRequestConfig = {
      ...config,
    };

    if (proxy) {
      requestConfig.proxy = formatProxyForAxios(proxy);
    }

    try {
      const response = await this.client.get(url, requestConfig);
      return response.data;
    } catch (error) {
      logger.error(`Failed to fetch ${url}:`, error);
      throw error;
    }
  }

  async post(
    url: string,
    data?: unknown,
    config?: AxiosRequestConfig
  ): Promise<unknown> {
    const proxy = this.proxyRotator.getNextProxy();
    const requestConfig: AxiosRequestConfig = {
      ...config,
    };

    if (proxy) {
      requestConfig.proxy = formatProxyForAxios(proxy);
    }

    try {
      const response = await this.client.post(url, data, requestConfig);
      return response.data;
    } catch (error) {
      logger.error(`Failed to POST ${url}:`, error);
      throw error;
    }
  }

  setUserAgent(userAgent: string): void {
    this.userAgent = userAgent;
    this.client.defaults.headers['User-Agent'] = userAgent;
  }
}
