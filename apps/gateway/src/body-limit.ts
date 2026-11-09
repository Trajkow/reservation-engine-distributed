import type {NextFunction, Request, Response} from 'express';

/** JSON bodies on app routes. */
export const APP_BODY_LIMIT = '100kb';
const AUTH_BODY_LIMIT_BYTES = 100 * 1024;

const tooLarge = (res: Response) =>
  res.status(413).json({error: 'PAYLOAD_TOO_LARGE', message: 'The request body is too large'});

/**
 * The proxied auth routes are streamed, so cap them here (mounted on `/api/auth`). Checks `Content-Length` up front and
 * counts streamed bytes for chunked uploads.
 */
export function authBodyLimit(req: Request, res: Response, next: NextFunction) {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > AUTH_BODY_LIMIT_BYTES) {
    tooLarge(res);
    return;
  }
  if (req.headers['transfer-encoding']) {
    let received = 0;
    req.on('data', (chunk: Buffer) => {
      received += chunk.length;
      if (received > AUTH_BODY_LIMIT_BYTES && !res.headersSent) {
        tooLarge(res);
        req.destroy();
      }
    });
  }
  next();
}
