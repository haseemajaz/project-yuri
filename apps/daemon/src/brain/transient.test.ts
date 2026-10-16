import { describe, it, expect } from 'vitest';
import { isDailyQuota, isOverloaded, memoryRetryDelayMs } from './transient';

describe('isOverloaded', () => {
  it('recognises a model overload (503 / UNAVAILABLE / high demand)', () => {
    expect(isOverloaded('{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}')).toBe(true);
    expect(isOverloaded('The model is overloaded. Please try again later.')).toBe(true);
    expect(isOverloaded({ status: 503, message: 'x' })).toBe(true);
  });

  it('does not treat quota, auth or bad requests as overload', () => {
    expect(isOverloaded('RESOURCE_EXHAUSTED: quota exceeded (429)')).toBe(false);
    expect(isOverloaded('{"error":{"code":400,"status":"INVALID_ARGUMENT"}}')).toBe(false);
    expect(isOverloaded('API key not valid')).toBe(false);
    expect(isOverloaded(undefined)).toBe(false);
  });
});

describe('memoryRetryDelayMs', () => {
  it('backs off 1 min, 5 min, 15 min, then gives up (startup catch-up still covers it)', () => {
    expect(memoryRetryDelayMs(0)).toBe(60_000);
    expect(memoryRetryDelayMs(1)).toBe(300_000);
    expect(memoryRetryDelayMs(2)).toBe(900_000);
    expect(memoryRetryDelayMs(3)).toBeNull();
  });
});

describe('isDailyQuota', () => {
  it('recognises a daily / per-project free-tier quota (429 / RESOURCE_EXHAUSTED)', () => {
    expect(isDailyQuota(new Error('429 RESOURCE_EXHAUSTED'))).toBe(true);
    expect(isDailyQuota('quota exceeded: GenerateRequestsPerDayPerProjectPerModel')).toBe(true);
    expect(isDailyQuota('PerDay limit reached')).toBe(true);
  });

  it('does not treat overloads or other failures as a daily quota', () => {
    expect(isDailyQuota(new Error('503 UNAVAILABLE'))).toBe(false);
    expect(isDailyQuota('This model is currently experiencing high demand')).toBe(false);
    expect(isDailyQuota(undefined)).toBe(false);
  });
});
