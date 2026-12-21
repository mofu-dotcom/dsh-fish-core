// Short-lived, task-scoped grants for on-demand Douyin actions.
// These are independent from chat-policy/video-policy/comments-policy so a
// one-off task never enables the plugin's background autonomous loops.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { resolveRuntimePaths } from './runtime-paths.mjs';

const FILE_NAME = 'task-grants.json';
const DEFAULT_TTL_MS = 10 * 60_000;

function filename(stateDir) { return path.join(stateDir, FILE_NAME); }
function read(stateDir) {
  const file = filename(stateDir);
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!value || value.version !== 1 || !Array.isArray(value.grants)) throw new Error('task-grants.json invalid');
    return value;
  } catch (error) {
    if (error.code === 'ENOENT') return { version: 1, grants: [] };
    throw new Error('任务授权记录无法读取，未执行任务。');
  }
}
function write(stateDir, value) {
  fs.mkdirSync(stateDir, { recursive: true });
  const file = filename(stateDir);
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  fs.renameSync(temporary, file);
}
function purge(grant, now) {
  if (grant.status === 'active' && now >= grant.expiresAt) return { ...grant, status: 'expired', closedAt: new Date(now).toISOString() };
  return grant;
}
export function listTaskGrants({ stateDir = resolveRuntimePaths().stateDir } = {}) {
  const now = Date.now();
  const doc = read(stateDir);
  const grants = doc.grants.map(grant => purge(grant, now));
  if (JSON.stringify(grants) !== JSON.stringify(doc.grants)) write(stateDir, { version: 1, grants });
  return grants;
}
export function issueTaskGrant({ stateDir = resolveRuntimePaths().stateDir, kind, recipientId, videoId, textHash, ttlMs = DEFAULT_TTL_MS } = {}) {
  if (typeof kind !== 'string' || !kind) throw new TypeError('task grant needs kind');
  const now = Date.now();
  const grant = {
    id: `taskgrant_${randomUUID()}`,
    kind, ...(recipientId ? { recipientId } : {}), ...(videoId ? { videoId } : {}),
    ...(textHash ? { textHash } : {}), createdAt: new Date(now).toISOString(),
    expiresAt: now + Math.max(1000, Math.min(ttlMs, 30 * 60_000)), status: 'active',
  };
  const doc = read(stateDir);
  doc.grants = doc.grants.map(item => purge(item, now));
  doc.grants.push(grant);
  write(stateDir, doc);
  return grant;
}
export function taskGrantValid(grant, now = Date.now()) {
  return grant?.status === 'active' && now < grant.expiresAt;
}
export function consumeTaskGrant(id, { stateDir = resolveRuntimePaths().stateDir } = {}) {
  const now = Date.now(), doc = read(stateDir), index = doc.grants.findIndex(item => item.id === id);
  if (index < 0) return null;
  const grant = purge(doc.grants[index], now);
  if (grant.status !== 'active') { doc.grants[index] = grant; write(stateDir, doc); return null; }
  grant.status = 'consumed'; grant.closedAt = new Date(now).toISOString();
  doc.grants[index] = grant; write(stateDir, doc); return grant;
}
export function revokeTaskGrant(id, { stateDir = resolveRuntimePaths().stateDir, reason = 'revoked' } = {}) {
  const doc = read(stateDir), index = doc.grants.findIndex(item => item.id === id);
  if (index < 0) return null;
  if (doc.grants[index].status === 'active') doc.grants[index] = { ...doc.grants[index], status: 'revoked', closedAt: new Date().toISOString(), reason };
  write(stateDir, doc); return doc.grants[index];
}
