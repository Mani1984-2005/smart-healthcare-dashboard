import { AppError } from '../utils/AppError.js';
import {
  DatabaseUnavailableError,
  DATABASE_UNAVAILABLE_CODE,
  DATABASE_UNAVAILABLE_MESSAGE,
  describeDatabaseErrorCause,
} from '../utils/dbError.js';
import { logger } from '../utils/logger.js';
import { env } from '../config/env.js';
import multer from 'multer';

const PRODUCTION_INTERNAL_ERROR_MESSAGE = 'An internal server error occurred.';

export const APPROVED_PRODUCTION_5XX_CODES = Object.freeze(
  new Set([
    'INTERNAL_ERROR',
    DATABASE_UNAVAILABLE_CODE,
    'AUTH_REQUIRED',
    'SERVICE_UNAVAILABLE',
    'BAD_GATEWAY',
    'GATEWAY_TIMEOUT',
  ])
);

const PRODUCTION_SAFE_5XX_MESSAGES_BY_CODE = Object.freeze({
  [DATABASE_UNAVAILABLE_CODE]: DATABASE_UNAVAILABLE_MESSAGE,
  AUTH_REQUIRED: 'Service authentication is not configured.',
});

const PRODUCTION_SAFE_5XX_MESSAGES_BY_STATUS = Object.freeze({
  502: 'A required upstream service is temporarily unavailable.',
  503: 'The service is temporarily unavailable.',
  504: 'The request timed out while waiting for an upstream service.',
});

function isProductionEnv() {
  return (process.env.NODE_ENV || env.nodeEnv || 'development') === 'production';
}

function getApprovedProduction5xxCode(rawCode) {
  return typeof rawCode === 'string' && APPROVED_PRODUCTION_5XX_CODES.has(rawCode)
    ? rawCode
    : 'INTERNAL_ERROR';
}

function getProductionSafe5xxMessage(statusCode, code) {
  if (code && PRODUCTION_SAFE_5XX_MESSAGES_BY_CODE[code]) {
    return PRODUCTION_SAFE_5XX_MESSAGES_BY_CODE[code];
  }
  return PRODUCTION_SAFE_5XX_MESSAGES_BY_STATUS[statusCode] || PRODUCTION_INTERNAL_ERROR_MESSAGE;
}

// 404 handler — placed after all routes
export function notFoundHandler(req, res, next) {
  next(AppError.notFound(`Route not found: ${req.method} ${req.originalUrl}`));
}

// Central error handler — must be registered last
// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  // If a response was already sent (e.g., timeout 504 or streaming response),
  // delegate to Express's default handler instead of attempting a second write.
  if (res.headersSent) {
    return next(err);
  }

  const isProd = isProductionEnv();
  let error = err;

  // Normalize Multer upload errors into AppError
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      error = AppError.payloadTooLarge(`File exceeds the ${env.maxFileSizeMb}MB limit`);
    } else {
      error = AppError.badRequest(`Upload error: ${err.message}`);
    }
  }

  // Normalize PostgreSQL constraint/input errors (omit internal constraint names in production)
  // 23505 unique violation -> 409 Conflict; 23503 foreign-key violation -> 400 Bad Request;
  // 22P02 invalid text representation -> 400 Bad Request.
  if (err?.code === '23505') {
    error = AppError.conflict(
      'Duplicate record detected',
      isProd ? undefined : { constraint: err.constraint }
    );
  } else if (err?.code === '23503') {
    error = AppError.badRequest(
      'Referenced record does not exist',
      isProd ? undefined : { constraint: err.constraint }
    );
  } else if (err?.code === '22P02') {
    error = AppError.badRequest('Invalid identifier format supplied');
  }

  const isAppError = error instanceof AppError;
  const isDbUnavailable =
    error instanceof DatabaseUnavailableError || error?.code === DATABASE_UNAVAILABLE_CODE;
  const statusCode = isDbUnavailable
    ? 503
    : isAppError && Number.isInteger(error.statusCode)
    ? error.statusCode
    : 500;
  const isServerError = statusCode >= 500;
  const rawCode = isDbUnavailable
    ? DATABASE_UNAVAILABLE_CODE
    : isAppError
    ? error.code
    : 'INTERNAL_ERROR';
  const code = isServerError
    ? isProd
      ? getApprovedProduction5xxCode(rawCode)
      : rawCode || 'INTERNAL_ERROR'
    : rawCode || 'BAD_REQUEST';

  const cause = error?.cause;
  const logMessage = isDbUnavailable && cause
    ? `${DATABASE_UNAVAILABLE_MESSAGE} (${describeDatabaseErrorCause(cause)})`
    : error?.message || PRODUCTION_INTERNAL_ERROR_MESSAGE;

  const logMeta = {
    requestId: req.requestId,
    statusCode,
    code,
    path: req.originalUrl,
    method: req.method,
    ...(isServerError ? { stack: cause?.stack || error?.stack } : {}),
    ...(isServerError && cause
      ? {
          causeCode: cause.code,
          causeMessage: describeDatabaseErrorCause(cause),
        }
      : {}),
  };

  const logFn = isServerError ? logger.error : logger.warn;
  logFn(logMessage, logMeta);

  const clientMessage = isDbUnavailable
    ? DATABASE_UNAVAILABLE_MESSAGE
    : isProd && isServerError
    ? getProductionSafe5xxMessage(statusCode, code)
    : error?.message || PRODUCTION_INTERNAL_ERROR_MESSAGE;

  const shouldOmitDetails = isDbUnavailable || (isProd && isServerError);
  const clientDetails = isAppError && !shouldOmitDetails ? error.details : undefined;
  const includeStack = !isProd && !isDbUnavailable;

  res.status(statusCode).json({
    success: false,
    error: {
      code,
      message: clientMessage,
      details: clientDetails,
      ...(req.requestId ? { requestId: req.requestId } : {}),
      ...(includeStack ? { stack: error?.stack } : {}),
    },
  });
}
