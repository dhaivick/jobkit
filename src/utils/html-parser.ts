import * as cheerio from 'cheerio';
import { getLogger } from '../logger.js';

const logger = getLogger('HtmlParser');

export function parseHtml(html: string): cheerio.CheerioAPI {
  try {
    return cheerio.load(html);
  } catch (error) {
    logger.error('Failed to parse HTML', error);
    throw new Error('Failed to parse HTML content');
  }
}

export function extractText($: cheerio.CheerioAPI, selector: string): string {
  return $(selector).text().trim();
}

export function extractAttr(
  $: cheerio.CheerioAPI,
  selector: string,
  attr: string
): string | undefined {
  return $(selector).attr(attr);
}

export function extractAll(
  $: cheerio.CheerioAPI,
  selector: string
): any[] {
  return $(selector).toArray();
}

export function extractHtml(
  $: cheerio.CheerioAPI,
  selector: string
): string {
  return $(selector).html() || '';
}

export function sanitizeText(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .trim();
}
