/**
 * Structural types so service-kit works with any generated Prisma client without depending on it:
 * `PrismaClient` and its interactive transaction client both satisfy these.
 */
export interface RawTx {
  $executeRawUnsafe(query: string, ...values: any[]): Promise<number>;
  $queryRawUnsafe<T = unknown>(query: string, ...values: any[]): Promise<T>;
}

export type TxOptions = {
  isolationLevel?: any;
  maxWait?: number;
  timeout?: number;
};

export interface TxRunner<Tx extends RawTx = RawTx> {
  $transaction<T>(fn: (tx: Tx) => Promise<T>, options?: TxOptions): Promise<T>;
}

/** Validate a SQL identifier (schema name) before interpolating it into raw SQL. */
export function quoteIdent(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/i.test(name)) throw new Error(`Invalid SQL identifier: ${name}`);
  return `"${name}"`;
}

/** Minimal logger shape (pino and Nest's Logger-like objects satisfy it). */
export interface KitLogger {
  debug(obj: unknown, msg?: string): void;
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
}

export const noopLogger: KitLogger = {debug() {}, info() {}, warn() {}, error() {}};
