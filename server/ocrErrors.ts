export class OcrProcessingError extends Error {
  statusCode: number;
  retryable: boolean;

  constructor(message: string, statusCode = 500, retryable = false) {
    super(message);
    this.name = 'OcrProcessingError';
    this.statusCode = statusCode;
    this.retryable = retryable;
  }
}
