export function notFound(request, response, next) {
  response.status(404).json({
    error: {
      code: 'NOT_FOUND',
      message: `Route ${request.method} ${request.originalUrl} was not found.`,
    },
  });
}
export function errorHandler(error, request, response, next) {
  if (response.headersSent) {
    return next(error);
  }

  const mongooseValidation = error.name === 'ValidationError' || error.name === 'CastError';
  const status = Number.isInteger(error.status) ? error.status : (mongooseValidation ? 400 : 500);
  const code = status >= 500 ? 'INTERNAL_ERROR' : (error.code ?? 'REQUEST_ERROR');
  const message = status >= 500 ? 'An unexpected server error occurred.' : error.message;

  response.status(status).json({ error: { code, message } });
}
