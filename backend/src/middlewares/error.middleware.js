import { ApiError } from "../utils/ApiError.js";

/**
 * Maps ApiError, SnehaSaha-1906 database domain errors, and Mongoose errors
 * to consistent JSON responses according to database/docs/integration-guide.md.
 */
export function errorHandler(err, req, res, _next) {
  let statusCode = err?.statusCode || 500;
  let message = err?.message || "Internal server error";
  let errors = err?.errors || [];

  if (err instanceof ApiError) {
    statusCode = err.statusCode;
    message = err.message;
    errors = err.errors;
  } else if (err?.name === "InsufficientFundsError") {
    statusCode = 402;
  } else if (err?.name === "AccountNotFoundError") {
    statusCode = 404;
  } else if (err?.name === "LockNotAcquiredError") {
    statusCode = 503;
  } else if (
    typeof message === "string" &&
    message.includes("not found or suspended")
  ) {
    statusCode = 403;
  } else if (
    typeof message === "string" &&
    message.includes("amountMinor must be a positive whole number")
  ) {
    statusCode = 400;
  } else if (err?.name === "ValidationError") {
    statusCode = 400;
    errors = Object.values(err.errors || {}).map((e) => e.message);
  } else if (err?.name === "CastError") {
    statusCode = 400;
    message = `Invalid ${err.path || "identifier"}`;
  } else if (err?.code === 11000) {
    statusCode = 409;
    message = "Duplicate resource conflict";
  }

  return res.status(statusCode).json({
    success: false,
    statusCode,
    message,
    errors,
    data: null,
  });
}

export function notFoundHandler(req, res) {
  return res.status(404).json({
    success: false,
    statusCode: 404,
    message: `Route not found: ${req.method} ${req.originalUrl}`,
    errors: [],
    data: null,
  });
}
