import { AppError } from './AppError.js';

export const DATABASE_UNAVAILABLE_CODE = 'DATABASE_UNAVAILABLE';
export const DATABASE_UNAVAILABLE_MESSAGE = 'The database service is temporarily unavailable.';

const PG_CONNECTION_SQLSTATES = new Set([
  '08000', // connection_exception
  '08001', // sqlclient_unable_to_establish_sqlconnection
  '08003', // connection_does_not_exist
  '08004', // sqlserver_rejected_establishment_of_sqlconnection
  '08006', // connection_failure
  '08007', // transaction_resolution_unknown
  // Note: 08P01 (protocol_violation) is deliberately excluded because it can arise from
  // wire-protocol / parameter-encoding bugs rather than a database outage.
  '53300', // too_many_connections
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now
]);

const SOCKET_CONNECTION_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'EAI_AGAIN',
]);

const PG_POOL_CONNECTION_MESSAGE_PATTERN =
  /timeout exceeded when trying to connect|connection terminated(?:\s+unexpectedly)?|client has encountered a connection error and is not queryable|cannot use a pool after calling end on the pool|the database system is (?:starting up|shutting down)|remaining connection slots are reserved/i;

export class DatabaseUnavailableError extends AppError {
  constructor(cause = null, message = DATABASE_UNAVAILABLE_MESSAGE) {
    super(message, 503, DATABASE_UNAVAILABLE_CODE, null);
    this.name = 'DatabaseUnavailableError';
    if (cause) {
      this.cause = cause;
    }
  }
}

export function isDatabaseConnectionError(err, visited = new Set()) {
  if (!err || typeof err !== 'object') return false;
  if (visited.has(err)) return false;
  visited.add(err);

  if (err instanceof DatabaseUnavailableError) return true;
  if (err instanceof AppError) return false;

  const code = typeof err.code === 'string' ? err.code.trim() : '';
  if (code) {
    if (PG_CONNECTION_SQLSTATES.has(code)) return true;
    if (SOCKET_CONNECTION_ERROR_CODES.has(code)) return true;
  }

  if (Array.isArray(err.errors) && err.errors.length > 0) {
    if (err.errors.some((child) => isDatabaseConnectionError(child, visited))) {
      return true;
    }
  }

  if (err.cause && isDatabaseConnectionError(err.cause, visited)) {
    return true;
  }

  const message = typeof err.message === 'string' ? err.message : '';
  if (message && PG_POOL_CONNECTION_MESSAGE_PATTERN.test(message)) {
    return true;
  }

  return false;
}

export function describeDatabaseErrorCause(err) {
  if (!err || typeof err !== 'object') return null;
  const parts = [];
  if (err.code) parts.push(`code=${err.code}`);
  if (err.message) parts.push(err.message);
  if (Array.isArray(err.errors) && err.errors.length > 0) {
    const childSummaries = err.errors
      .map((child) => child?.message || child?.code)
      .filter(Boolean);
    if (childSummaries.length > 0) {
      parts.push(childSummaries.join('; '));
    }
  }
  return parts.join(' ').trim() || err.name || 'Database connection error';
}

export async function wrapDatabaseOperation(operation) {
  try {
    return await operation();
  } catch (err) {
    if (err instanceof DatabaseUnavailableError) {
      throw err;
    }
    if (isDatabaseConnectionError(err)) {
      throw new DatabaseUnavailableError(err);
    }
    throw err;
  }
}

export async function dbQuery(client, text, params) {
  return wrapDatabaseOperation(() => client.query(text, params));
}

export async function dbConnect(poolInstance) {
  return wrapDatabaseOperation(() => poolInstance.connect());
}
