// Local bridge installed for the fish-core / Douyin memory sharing pilot.
// It reads state/fish-bridge.json (paths only, no memory content) and calls
// fish-core's read-only, audience-scoped getExternalContext().
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveRuntimePaths } from './runtime-paths.mjs';

function bridgeConfigPath() {
  return process.env.FISH_CORE_DOUYIN_BRIDGE_CONFIG
    || path.join(resolveRuntimePaths().stateDir, 'fish-bridge.json');
}

function readConfig() {
  let value;
  try {
    value = JSON.parse(readFileSync(bridgeConfigPath(), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error('鱼核记忆桥配置无法读取，未生成对外内容。');
  }
  if (!value || value.version !== 1 || value.enabled !== true || typeof value.modulePath !== 'string' || typeof value.dbPath !== 'string') {
    throw new Error('鱼核记忆桥配置无效，未生成对外内容。');
  }
  return value;
}

export function isFishBridgeConfigured() {
  return readConfig() !== null;
}

/**
 * Return null when no bridge is configured (keeps the unmodified plugin usable),
 * otherwise the fish-core context result. Configuration errors throw so caller
 * never silently falls back to the plugin's separate memory store.
 */
export async function getFishContext({ scene, audience, query = '', limit = 8 }) {
  const config = readConfig();
  if (!config) return null;
  const module = await import(pathToFileURL(config.modulePath).href);
  if (typeof module.getExternalContext !== 'function') {
    throw new Error('鱼核记忆桥模块不可用，未生成对外内容。');
  }
  return module.getExternalContext({
    dbPath: config.dbPath,
    ...(config.characterId ? { characterId: config.characterId } : {}),
    channel: 'douyin',
    scene,
    audience,
    query,
    limit,
  });
}
