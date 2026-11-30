export type HttpErrorStatus = 400 | 401 | 403 | 404 | 409 | 413 | 500 | 501;

export class HttpError extends Error {
    readonly status: HttpErrorStatus;
    readonly details?: Record<string, unknown>;

    constructor(status: HttpErrorStatus, message: string, details?: Record<string, unknown>) {
        super(message);
        this.name = 'HttpError';
        this.status = status;
        this.details = details;
    }
}
