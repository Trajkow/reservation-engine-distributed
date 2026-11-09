import {Injectable} from '@nestjs/common';
import {AppError} from '@rd/service-kit';
import type {Tx} from '../types.js';

export type IdempotencyOperation = 'CREATE_RESERVATION' | 'CANCEL_RESERVATION';

export type ClaimInput = {
  providerId: string;
  actorUserId: string;
  operation: IdempotencyOperation;
  key: string;
  requestHash: string;
};

export type Claim = {kind: 'claimed'; id: string} | {kind: 'replay'; status: number; body: unknown};

/**
 * Only used inside a TenantTx.run. The claim row lives in the same transaction as the reservation write, so a
 * failed operation rolls the key back and a retry runs again; only successful responses are ever stored.
 */
@Injectable()
export class IdempotencyRepository {
  async claim(tx: Tx, input: ClaimInput): Promise<Claim> {
    // A concurrent request with the same key blocks on the unique index until the first transaction ends.
    const inserted = await tx.$queryRaw<{id: string}[]>`
      INSERT INTO reservation.idempotency_key (id, provider_id, actor_user_id, operation, key, request_hash)
      VALUES (gen_random_uuid()::text, ${input.providerId}, ${input.actorUserId},
              ${input.operation}::"reservation"."IdempotencyOperation", ${input.key}, ${input.requestHash})
      ON CONFLICT (provider_id, actor_user_id, operation, key) DO NOTHING
      RETURNING id`;
    if (inserted.length) return {kind: 'claimed', id: inserted[0].id};

    const [existing] = await tx.$queryRaw<{request_hash: string; response_status: number | null; response_body: unknown}[]>`
      SELECT request_hash, response_status, response_body
      FROM reservation.idempotency_key
      WHERE provider_id = ${input.providerId} AND actor_user_id = ${input.actorUserId}
        AND operation = ${input.operation}::"reservation"."IdempotencyOperation" AND key = ${input.key}`;

    if (!existing) throw new AppError('IN_PROGRESS', 'A request with this Idempotency-Key is in progress');
    if (existing.request_hash !== input.requestHash) {
      throw new AppError('IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was used with a different request');
    }
    if (existing.response_status === null) {
      throw new AppError('IN_PROGRESS', 'A request with this Idempotency-Key is in progress');
    }
    return {kind: 'replay', status: existing.response_status, body: existing.response_body};
  }

  async complete(tx: Tx, id: string, result: {reservationId: string; status: number; body: unknown}): Promise<void> {
    await tx.$executeRaw`
      UPDATE reservation.idempotency_key
      SET reservation_id = ${result.reservationId}, response_status = ${result.status},
          response_body = ${JSON.stringify(result.body)}::jsonb
      WHERE id = ${id}`;
  }
}

/** Required on reservation create, cancel and reschedule: 1-100 characters. */
export function parseIdempotencyKey(key: string | undefined): string {
  if (!key || key.length < 1 || key.length > 100) {
    throw new AppError('IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header (1-100 characters) is required');
  }
  return key;
}
