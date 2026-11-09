import {BadRequestException, ForbiddenException, NotFoundException, PayloadTooLargeException, UnauthorizedException} from '@nestjs/common';
import {Metadata, status} from '@grpc/grpc-js';
import {AppError, toGrpcError} from '@rd/service-kit';
import {describe, expect, it} from 'vitest';
import {mapError} from './errors.js';
import {trustProxySetting} from './rate-limit.js';
import {parseIdempotencyKey} from './validation.js';

describe('mapError', () => {
  it('AppError -> its status and {error, message, ...details}', () => {
    expect(mapError(new AppError('SLUG_TAKEN', 'taken'))).toMatchObject({status: 409, body: {error: 'SLUG_TAKEN', message: 'taken'}});
    expect(mapError(new AppError('VALIDATION_FAILED', 'bad', 400, {issues: [1]})).body).toEqual({error: 'VALIDATION_FAILED', message: 'bad', issues: [1]});
  });

  it('gRPC error with trailers (as sent by a service) -> the monolith status and code', () => {
    const grpcErr = toGrpcError(new AppError('CANCELLATION_CUTOFF_PASSED', 'too late'));
    expect(mapError(grpcErr)).toMatchObject({status: 409, body: {error: 'CANCELLATION_CUTOFF_PASSED', message: 'too late'}});
  });

  it('gRPC UNAVAILABLE / DEADLINE_EXCEEDED without trailers -> 503 / 504', () => {
    const raw = (code: number) => ({code, details: 'x', message: 'x', metadata: new Metadata()});
    expect(mapError(raw(status.UNAVAILABLE))).toMatchObject({status: 503, body: {error: 'UPSTREAM_UNAVAILABLE'}});
    expect(mapError(raw(status.DEADLINE_EXCEEDED))).toMatchObject({status: 504, body: {error: 'UPSTREAM_TIMEOUT'}});
    expect(mapError(raw(status.NOT_FOUND))).toMatchObject({status: 404, body: {error: 'NOT_FOUND'}});
    expect(mapError(raw(status.UNKNOWN))).toMatchObject({status: 500, body: {error: 'INTERNAL'}});
  });

  it('Nest HttpExceptions keep the monolith shapes', () => {
    expect(mapError(new UnauthorizedException())).toMatchObject({status: 401, body: {error: 'HTTP_401', message: 'Unauthorized'}});
    expect(mapError(new NotFoundException('Cannot GET /x'))).toMatchObject({status: 404, body: {error: 'HTTP_404'}});
    expect(mapError(new ForbiddenException({error: 'ROLE_REQUIRED', message: 'Requires role: PROVIDER'}))).toMatchObject({
      status: 403,
      body: {error: 'ROLE_REQUIRED', message: 'Requires role: PROVIDER'},
    });
    const validation = new BadRequestException({error: 'VALIDATION_FAILED', message: 'Request validation failed', issues: []});
    expect(mapError(validation)).toMatchObject({status: 400, body: {error: 'VALIDATION_FAILED', issues: []}});
    expect(mapError(new PayloadTooLargeException())).toMatchObject({status: 413, body: {error: 'PAYLOAD_TOO_LARGE'}});
  });

  it('429 -> RATE_LIMITED', () => {
    expect(mapError(Object.assign(new AppError('RATE_LIMITED', 'm'), {}))).toMatchObject({status: 429, body: {error: 'RATE_LIMITED'}});
  });

  it('body-parser errors', () => {
    expect(mapError({type: 'entity.too.large', status: 413})).toMatchObject({status: 413, body: {error: 'PAYLOAD_TOO_LARGE'}});
    expect(mapError({type: 'entity.parse.failed', status: 400})).toMatchObject({status: 400, body: {error: 'INVALID_JSON'}});
    expect(mapError({type: 'encoding.unsupported', status: 415})).toMatchObject({status: 415, body: {error: 'UNSUPPORTED_MEDIA_TYPE'}});
    expect(mapError({type: 'other', status: 418})).toMatchObject({status: 418, body: {error: 'HTTP_418'}});
  });

  it('database errors are mapped defensively, anything else is a hidden 500', () => {
    expect(mapError({code: '23505'})).toMatchObject({status: 409, body: {error: 'CONFLICT'}});
    const unknown = mapError(new Error('boom: secret'));
    expect(unknown).toMatchObject({status: 500, unexpected: true, body: {error: 'INTERNAL', message: 'Internal server error'}});
    expect(JSON.stringify(unknown.body)).not.toContain('secret');
  });
});

describe('helpers', () => {
  it('Idempotency-Key must be 1-100 characters', () => {
    expect(parseIdempotencyKey('abc')).toBe('abc');
    expect(parseIdempotencyKey(['abc', 'def'])).toBe('abc');
    for (const bad of [undefined, '', 'x'.repeat(101)]) {
      expect(() => parseIdempotencyKey(bad)).toThrow(/Idempotency-Key/);
    }
  });

  it('TRUST_PROXY parsing', () => {
    expect(trustProxySetting(undefined)).toBe(false);
    expect(trustProxySetting('false')).toBe(false);
    expect(trustProxySetting('true')).toBe(true);
    expect(trustProxySetting('2')).toBe(2);
    expect(trustProxySetting('10.0.0.0/8')).toBe('10.0.0.0/8');
  });
});
