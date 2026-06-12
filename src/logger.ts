import { pino, Logger } from 'pino';

let globalLogger: Logger;

export function initializeLogger(verbose: boolean = false): Logger {
  globalLogger = pino({ level: verbose ? 'debug' : 'info' });
  return globalLogger;
}

export function getLogger(name: string): Logger {
  if (!globalLogger) {
    globalLogger = initializeLogger();
  }
  return globalLogger.child({ module: name });
}

export type { Logger };
