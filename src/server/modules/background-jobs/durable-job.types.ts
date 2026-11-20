import type { DurableJobState } from './durable-job.engine';

export type ReportRange = 'today' | '7days' | 'month';
export interface ReportJobDocument extends DurableJobState {
  kind: 'BACKGROUND_JOB'; version: 1; eventType: 'ANALYTICS_REPORT'; eventVersion: 1;
  payload: { range: ReportRange }; completedAt: string | null; result: Record<string, unknown> | null;
}
const states = new Set(['PENDING', 'PROCESSING', 'RETRY', 'SUCCEEDED', 'FAILED']);
const nullableDate = (value: unknown) => value === null || (typeof value === 'string' && Number.isFinite(Date.parse(value)));
export function parseReportJob(value: unknown): ReportJobDocument | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const d = value as Record<string, unknown>;
  const payload = d.payload as { range?: unknown } | null;
  if (d.kind !== 'BACKGROUND_JOB' || d.version !== 1 || d.eventType !== 'ANALYTICS_REPORT' || d.eventVersion !== 1 ||
    !payload || typeof payload !== 'object' || Array.isArray(payload) || !['today','7days','month'].includes(String(payload.range)) ||
    Object.keys(payload).some(key => key !== 'range') || !states.has(String(d.status)) ||
    !Number.isSafeInteger(d.attemptCount) || Number(d.attemptCount) < 0 ||
    !nullableDate(d.firstAttemptAt) || !nullableDate(d.lastAttemptAt) || !nullableDate(d.completedAt) ||
    (d.status==='SUCCEEDED'&&(d.completedAt===null||d.result===null)) ||
    typeof d.nextAttemptAt !== 'string' || !Number.isFinite(Date.parse(d.nextAttemptAt)) ||
    typeof d.expiresAt !== 'string' || !Number.isFinite(Date.parse(d.expiresAt)) ||
    !nullableDate(d.leaseExpiresAt) || (d.leaseToken !== null && typeof d.leaseToken !== 'string') ||
    (d.lastError !== null && typeof d.lastError !== 'string') ||
    (d.result !== null && (!d.result || typeof d.result !== 'object' || Array.isArray(d.result))) ||
    JSON.stringify(value).length > 131072) return null;
  return d as unknown as ReportJobDocument;
}
export function createReportJob(range: ReportRange, now = new Date()): ReportJobDocument {
  return { kind: 'BACKGROUND_JOB', version: 1, eventType: 'ANALYTICS_REPORT', eventVersion: 1,
    payload: { range }, status: 'PENDING', attemptCount: 0, firstAttemptAt: null, lastAttemptAt: null,
    nextAttemptAt: now.toISOString(), expiresAt: new Date(+now + 86400000).toISOString(),
    leaseToken: null, leaseExpiresAt: null, lastError: null, completedAt: null, result: null };
}
