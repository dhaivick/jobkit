import { ProxyConfig } from '../types/index.js';
import { getLogger } from '../logger.js';

const logger = getLogger('ProxyUtil');

export class ProxyRotator {
  private proxies: ProxyConfig[];
  private currentIndex: number = 0;

  constructor(proxyUrls?: string[]) {
    this.proxies = proxyUrls ? proxyUrls.map(parseProxyUrl) : [];
    if (this.proxies.length > 0) {
      logger.info(`Initialized ProxyRotator with ${this.proxies.length} proxies`);
    }
  }

  getNextProxy(): ProxyConfig | null {
    if (this.proxies.length === 0) {
      return null;
    }

    const proxy = this.proxies[this.currentIndex];
    this.currentIndex = (this.currentIndex + 1) % this.proxies.length;
    return proxy;
  }

  hasProxies(): boolean {
    return this.proxies.length > 0;
  }

  getProxyCount(): number {
    return this.proxies.length;
  }
}

export function parseProxyUrl(
  proxyUrl: string
): ProxyConfig {
  try {
    const url = new URL(proxyUrl.includes('://') ? proxyUrl : `http://${proxyUrl}`);
    const auth =
      url.username && url.password
        ? {
            username: decodeURIComponent(url.username),
            password: decodeURIComponent(url.password),
          }
        : undefined;

    const protocol = (url.protocol.replace(':', '') || 'http') as
      | 'http'
      | 'https'
      | 'socks5';
    const port = parseInt(url.port) || (protocol === 'https' ? 443 : 80);

    return {
      protocol,
      host: url.hostname,
      port,
      auth,
    };
  } catch (error) {
    logger.warn(`Failed to parse proxy URL: ${proxyUrl}`, error);
    throw new Error(`Invalid proxy URL format: ${proxyUrl}`);
  }
}

export function formatProxyForAxios(proxy: ProxyConfig): {
  protocol: string;
  host: string;
  port: number;
  auth?: { username: string; password: string };
} {
  return {
    protocol: proxy.protocol,
    host: proxy.host,
    port: proxy.port,
    auth: proxy.auth,
  };
}
