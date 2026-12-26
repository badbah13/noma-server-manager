/**
 * Structured, user-friendly errors. Every error that crosses the API boundary is a NomaError
 * with a stable code, a message a beginner can understand and an optional hint.
 */
export class NomaError extends Error {
  readonly code: string;
  readonly hint: string | null;
  readonly details: string | null;
  readonly httpStatus: number;

  constructor(code: string, message: string, options: { hint?: string | null; details?: string | null; httpStatus?: number; cause?: unknown } = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'NomaError';
    this.code = code;
    this.hint = options.hint ?? null;
    this.details = options.details ?? null;
    this.httpStatus = options.httpStatus ?? defaultStatusFor(code);
  }

  toJSON(): { error: { code: string; message: string; hint: string | null; details: string | null } } {
    return {
      error: {
        code: this.code,
        message: this.message,
        hint: this.hint,
        details: this.details,
      },
    };
  }
}

function defaultStatusFor(code: string): number {
  if (code === 'UNAUTHORIZED') return 401;
  if (code === 'FORBIDDEN' || code === 'FORBIDDEN_PATH' || code === 'PATH_TRAVERSAL' || code === 'CSRF_FAILED') return 403;
  if (code === 'NOT_FOUND' || code.endsWith('_NOT_FOUND')) return 404;
  if (code === 'CONFLICT' || code === 'PORT_IN_USE' || code === 'SERVER_ALREADY_RUNNING' || code === 'PROCESS_NOT_RUNNING' || code === 'NOT_INSTALLED' || code === 'EULA_NOT_ACCEPTED' || code === 'SERVER_FILES_INVALID') return 409;
  if (code === 'RATE_LIMITED') return 429;
  if (code === 'UPLOAD_TOO_LARGE' || code === 'PAYLOAD_TOO_LARGE') return 413;
  if (code.endsWith('_INVALID') || code === 'INVALID_INPUT' || code === 'VALIDATION_FAILED' || code === 'COMMAND_REJECTED') return 400;
  if (code === 'DOWNLOAD_FAILED' || code === 'UPSTREAM_ERROR' || code === 'DEPENDENCY_MISSING') return 502;
  return 500;
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export function toNomaError(err: unknown): NomaError {
  if (err instanceof NomaError) return err;
  if (err instanceof Error) {
    return new NomaError('INTERNAL_ERROR', err.message || 'An unexpected error occurred.', {
      details: err.stack ?? null,
      cause: err,
    });
  }
  return new NomaError('INTERNAL_ERROR', String(err));
}

export function isErrno(err: unknown, code: string): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === code;
}

export const err = {
  notFound(what: string): NomaError {
    return new NomaError('NOT_FOUND', `${what} was not found.`);
  },
  invalid(message: string, hint?: string): NomaError {
    return new NomaError('INVALID_INPUT', message, { hint: hint ?? null });
  },
  unauthorized(message = 'Authentication is required.'): NomaError {
    return new NomaError('UNAUTHORIZED', message);
  },
  forbidden(message = 'You are not allowed to do that.'): NomaError {
    return new NomaError('FORBIDDEN', message);
  },
  pathTraversal(message = 'That path is outside the server folder.'): NomaError {
    return new NomaError('PATH_TRAVERSAL', message, {
      hint: 'Only files inside the selected server folder can be accessed.',
    });
  },
  conflict(message: string): NomaError {
    return new NomaError('CONFLICT', message);
  },
  internal(message: string, details?: string): NomaError {
    return new NomaError('INTERNAL_ERROR', message, { details: details ?? null });
  },
};
