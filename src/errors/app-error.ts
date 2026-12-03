export class AppError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.statusCode = statusCode;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
export class NotFoundError extends AppError {
  constructor(message = "Resource not found.") {
    super(message, 404);
  }
}
export class BadRequestError extends AppError {
  constructor(message = "Bad Request.") {
    super(message, 400);
  }
}
export class TooManyRequestsError extends AppError {
  constructor(message = "Too many requests.") {
    super(message, 429);
  }
}
export class PaymentRequiredError extends AppError {
  constructor(message = "Payment required.") {
    super(message, 402);
  }
}

export class ConflictError extends AppError {
  constructor(message = "Conflict detected.") {
    super(message, 409);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = "Missing or invalid API key.") {
    super(message, 401);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = "Access denied for this tenant.") {
    super(message, 403);
  }
}
