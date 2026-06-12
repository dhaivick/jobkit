import { getLogger } from '../logger.js';
import { CompensationInterval, Salary } from '../types/index.js';

const logger = getLogger('TextProcessor');

const SALARY_PATTERN = /(\$[\d,]+(?:\.\d{2})?)\s*(?:-|–|to)\s*(\$?[\d,]+(?:\.\d{2})?)/i;
const SINGLE_SALARY_PATTERN = /\$[\d,]+(?:\.\d{2})?/;

export function extractSalary(text: string): Salary | undefined {
  if (!text) return undefined;

  const match = text.match(SALARY_PATTERN);
  if (!match) {
    const singleMatch = text.match(SINGLE_SALARY_PATTERN);
    if (singleMatch) {
      const amount = parseFloat(singleMatch[0].replace(/[$,]/g, ''));
      return {
        min: amount,
        max: amount,
        currency: 'USD',
        interval: determineSalaryInterval(text),
      };
    }
    return undefined;
  }

  const min = parseFloat(match[1].replace(/[$,]/g, ''));
  const max = parseFloat(match[2].replace(/[$,]/g, ''));

  return {
    min,
    max,
    currency: 'USD',
    interval: determineSalaryInterval(text),
  };
}

export function determineSalaryInterval(
  text: string
): CompensationInterval {
  const lower = text.toLowerCase();
  if (lower.includes('hourly') || lower.includes('/hr')) {
    return CompensationInterval.HOURLY;
  }
  if (lower.includes('daily') || lower.includes('/day')) {
    return CompensationInterval.DAILY;
  }
  if (lower.includes('weekly') || lower.includes('/week')) {
    return CompensationInterval.WEEKLY;
  }
  return CompensationInterval.YEARLY; // default
}

export function extractEmails(text: string): string[] {
  const emailPattern = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
  return text.match(emailPattern) || [];
}

export function extractUrls(text: string): string[] {
  const urlPattern = /https?:\/\/[^\s]+/g;
  return text.match(urlPattern) || [];
}

export function normalizeText(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .trim();
}

export function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  return text.substring(0, maxLength) + '...';
}

export function calculatePostAge(postedDate: Date): number {
  const now = new Date();
  const diffMs = now.getTime() - postedDate.getTime();
  return Math.floor(diffMs / (1000 * 60 * 60)); // return hours
}

export function parseDate(dateString: string): Date | null {
  try {
    // Handle common date formats
    if (dateString.includes('ago')) {
      return parseDateAgo(dateString);
    }

    const date = new Date(dateString);
    if (!isNaN(date.getTime())) {
      return date;
    }

    return null;
  } catch (error) {
    logger.warn(`Failed to parse date: ${dateString}`);
    return null;
  }
}

export function parseDateAgo(dateString: string): Date {
  const now = new Date();
  const lowerCase = dateString.toLowerCase();

  // Extract number and unit
  const match = dateString.match(/(\d+)\s*(second|minute|hour|day|week|month)s?\s*ago/i);
  if (!match) {
    return now;
  }

  const [, numStr, unit] = match;
  const num = parseInt(numStr);

  const units: Record<string, number> = {
    second: 1000,
    minute: 60 * 1000,
    hour: 60 * 60 * 1000,
    day: 24 * 60 * 60 * 1000,
    week: 7 * 24 * 60 * 60 * 1000,
    month: 30 * 24 * 60 * 60 * 1000,
  };

  const ms = units[unit.toLowerCase()] || 0;
  return new Date(now.getTime() - num * ms);
}
