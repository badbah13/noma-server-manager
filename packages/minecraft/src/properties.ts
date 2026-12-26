import { err, type PropertiesView, type PropertyDefinition } from '@noma/shared';

export interface PropertyDefInternal extends PropertyDefinition {
  defaultValue: string;
}

const def = (
  key: string,
  label: string,
  description: string,
  type: PropertyDefinition['type'],
  group: PropertyDefinition['group'],
  defaultValue: string,
  extra: Partial<PropertyDefInternal> = {},
): PropertyDefInternal => ({
  key,
  label,
  description,
  type,
  group,
  defaultValue,
  restartRequired: true,
  ...extra,
});

/** Friendly definitions for server.properties. Unknown keys are always preserved. */
export const PROPERTY_DEFINITIONS: PropertyDefInternal[] = [
  def('motd', 'Server name (MOTD)', 'The text players see in their server list.', 'string', 'basic', 'A Minecraft Server', { restartRequired: false }),
  def('server-port', 'Server port', 'The port players connect to. Default is 25565.', 'number', 'basic', '25565', { min: 1, max: 65535 }),
  def('max-players', 'Max players', 'Maximum number of players that can play at once.', 'number', 'basic', '20', { min: 1, max: 10000, restartRequired: false }),
  def('difficulty', 'Difficulty', 'How hard the game is.', 'enum', 'basic', 'easy', { options: ['peaceful', 'easy', 'normal', 'hard'], restartRequired: false }),
  def('gamemode', 'Game mode', 'The default game mode for new players.', 'enum', 'basic', 'survival', { options: ['survival', 'creative', 'adventure', 'spectator'], restartRequired: false }),
  def('online-mode', 'Online mode', 'Verify players with Mojang. Turn off only for testing or private proxy setups.', 'boolean', 'basic', 'true'),
  def('white-list', 'Whitelist', 'Only allow players on the whitelist to join.', 'boolean', 'basic', 'false'),
  def('pvp', 'PVP', 'Allow players to damage each other.', 'boolean', 'basic', 'true', { restartRequired: false }),
  def('spawn-protection', 'Spawn protection', 'Radius around spawn where only operators can build. 0 disables it.', 'number', 'basic', '16', { min: 0, max: 1000, restartRequired: false }),
  def('level-name', 'World folder name', 'The folder that holds the main world.', 'string', 'basic', 'world'),
  def('allow-nether', 'Allow Nether', 'Let players travel to the Nether.', 'boolean', 'gameplay', 'true'),
  def('allow-flight', 'Allow flight', 'Allow players to fly in survival mode (prevents kicks for flying).', 'boolean', 'gameplay', 'false', { restartRequired: false }),
  def('hardcore', 'Hardcore', 'Hardcore mode. Death bans the player.', 'boolean', 'gameplay', 'false'),
  def('enable-command-block', 'Command blocks', 'Enable command blocks.', 'boolean', 'gameplay', 'false', { restartRequired: false }),
  def('force-gamemode', 'Force game mode', 'Force players into the default game mode when they join.', 'boolean', 'gameplay', 'false', { restartRequired: false }),
  def('player-idle-timeout', 'Idle timeout', 'Kick players who are idle for this many minutes. 0 disables it.', 'number', 'gameplay', '0', { min: 0, max: 10000, restartRequired: false }),
  def('view-distance', 'View distance', 'How many chunks players can see. Lower uses less CPU and RAM.', 'number', 'world', '10', { min: 3, max: 32, restartRequired: false }),
  def('simulation-distance', 'Simulation distance', 'How many chunks around players are fully simulated.', 'number', 'world', '10', { min: 3, max: 32, restartRequired: false }),
  def('level-seed', 'Level seed', 'The world seed. Leave empty for a random seed.', 'string', 'world', ''),
  def('level-type', 'Level type', 'The world generator preset.', 'string', 'world', 'minecraft:normal'),
  def('generate-structures', 'Generate structures', 'Generate villages, temples and other structures.', 'boolean', 'world', 'true'),
  def('max-world-size', 'Max world size', 'Maximum radius of the world in blocks.', 'number', 'world', '29999984', { min: 1, max: 29999984, restartRequired: false }),
  def('spawn-animals', 'Spawn animals', 'Allow animals to spawn.', 'boolean', 'world', 'true', { restartRequired: false }),
  def('spawn-monsters', 'Spawn monsters', 'Allow monsters to spawn.', 'boolean', 'world', 'true', { restartRequired: false }),
  def('spawn-npcs', 'Spawn villagers', 'Allow villagers to spawn.', 'boolean', 'world', 'true', { restartRequired: false }),
  def('enable-status', 'Show in server list', 'Show the server in the player server list.', 'boolean', 'network', 'true', { restartRequired: false }),
  def('hide-online-players', 'Hide player list', 'Do not send the online player list to clients.', 'boolean', 'network', 'false', { restartRequired: false }),
  def('server-ip', 'Bind address', 'Leave empty to listen on all network interfaces.', 'string', 'network', ''),
  def('enable-query', 'Query protocol', 'Enable the GameSpy4 query protocol.', 'boolean', 'network', 'false'),
  def('query.port', 'Query port', 'Port for the query protocol.', 'number', 'network', '25565', { min: 1, max: 65535 }),
  def('enable-rcon', 'RCON', 'Enable remote console (RCON). Not needed by Noma.', 'boolean', 'network', 'false'),
  def('rcon.port', 'RCON port', 'Port for RCON.', 'number', 'network', '25575', { min: 1, max: 65535 }),
  def('rcon.password', 'RCON password', 'Password for RCON.', 'string', 'network', ''),
  def('network-compression-threshold', 'Compression threshold', 'Packet size above which packets are compressed. -1 disables it.', 'number', 'network', '256', { min: -1, max: 65536 }),
  def('enforce-secure-profile', 'Require secure chat', 'Require players to have a Mojang signed chat profile.', 'boolean', 'advanced', 'true', { restartRequired: false }),
  def('enforce-whitelist', 'Enforce whitelist', 'Remove players who are not whitelisted when the whitelist is reloaded.', 'boolean', 'advanced', 'false'),
  def('max-tick-time', 'Max tick time', 'Watchdog limit in milliseconds. -1 disables the watchdog.', 'number', 'advanced', '60000', { min: -1, max: 600000 }),
  def('max-chained-neighbor-updates', 'Max chained updates', 'Limit for chained neighbor block updates.', 'number', 'advanced', '1000000'),
  def('sync-chunk-writes', 'Sync chunk writes', 'Write chunks synchronously. Safer backups, slower world saves.', 'boolean', 'advanced', 'false'),
  def('entity-broadcast-range-percentage', 'Entity view range', 'How far players see entities, as a percentage.', 'number', 'advanced', '100', { min: 10, max: 1000, restartRequired: false }),
  def('op-permission-level', 'Operator level', 'Default permission level for operators.', 'enum', 'advanced', '4', { options: ['1', '2', '3', '4'] }),
  def('function-permission-level', 'Function level', 'Permission level for command functions.', 'enum', 'advanced', '2', { options: ['1', '2', '3', '4'] }),
  def('broadcast-console-to-ops', 'Broadcast console to ops', 'Show console commands to operators.', 'boolean', 'advanced', 'true', { restartRequired: false }),
  def('broadcast-rcon-to-ops', 'Broadcast RCON to ops', 'Show RCON commands to operators.', 'boolean', 'advanced', 'true', { restartRequired: false }),
  def('require-resource-pack', 'Require resource pack', 'Kick players who decline the resource pack.', 'boolean', 'advanced', 'false', { restartRequired: false }),
  def('resource-pack', 'Resource pack URL', 'URL of a resource pack players should download.', 'string', 'advanced', '', { restartRequired: false }),
  def('resource-pack-prompt', 'Resource pack prompt', 'Text shown when asking players to download the resource pack.', 'string', 'advanced', '', { restartRequired: false }),
  def('resource-pack-sha1', 'Resource pack SHA-1', 'SHA-1 hash of the resource pack.', 'string', 'advanced', '', { restartRequired: false }),
  def('rate-limit', 'Packet rate limit', 'Maximum packets per second per player. 0 disables it.', 'number', 'advanced', '0', { min: 0, max: 100000 }),
  def('prevent-proxy-connections', 'Block proxy connections', 'Reject players whose IP does not match their Mojang session.', 'boolean', 'advanced', 'false'),
  def('pause-when-empty-seconds', 'Pause when empty', 'Pause the server after this many seconds without players. 0 disables it.', 'number', 'advanced', '60', { min: 0, max: 86400 }),
  def('log-ips', 'Log player IPs', 'Write player IP addresses to the server log.', 'boolean', 'advanced', 'true', { restartRequired: false }),
];

/** Friendly definitions for the Bedrock Dedicated Server properties file. */
export const BEDROCK_PROPERTY_DEFINITIONS: PropertyDefInternal[] = [
  def('server-name', 'Server name', 'The name players see in their server list.', 'string', 'basic', 'Dedicated Server'),
  def('server-port', 'Server port (UDP)', 'The UDP port players connect to. Default is 19132.', 'number', 'basic', '19132', { min: 1, max: 65535 }),
  def('gamemode', 'Game mode', 'The default game mode for new players.', 'enum', 'basic', 'survival', { options: ['survival', 'creative', 'adventure'] }),
  def('difficulty', 'Difficulty', 'How hard the game is.', 'enum', 'basic', 'easy', { options: ['peaceful', 'easy', 'normal', 'hard'] }),
  def('max-players', 'Max players', 'Maximum number of players that can play at once.', 'number', 'basic', '10', { min: 1, max: 1000 }),
  def('online-mode', 'Online mode', 'Verify players with Xbox Live. Turn off only for testing or private setups.', 'boolean', 'basic', 'true'),
  def('allow-list', 'Allow list', 'Only allow players on the allow list to join.', 'boolean', 'basic', 'false', { restartRequired: false }),
  def('allow-cheats', 'Allow cheats', 'Allow commands and cheats for operators.', 'boolean', 'gameplay', 'false', { restartRequired: false }),
  def('force-gamemode', 'Force game mode', 'Force players into the default game mode when they join.', 'boolean', 'gameplay', 'false', { restartRequired: false }),
  def('default-player-permission-level', 'Default player permission', 'Permission level for new players.', 'enum', 'gameplay', 'member', { options: ['visitor', 'member', 'operator'] }),
  def('player-idle-timeout', 'Idle timeout', 'Kick players who are idle for this many minutes. 0 disables it.', 'number', 'gameplay', '30', { min: 0, max: 10000 }),
  def('level-name', 'World folder name', 'The folder under worlds that holds the main world.', 'string', 'world', 'Bedrock level'),
  def('level-seed', 'Level seed', 'The world seed. Leave empty for a random seed.', 'string', 'world', ''),
  def('view-distance', 'View distance', 'How many chunks players can see.', 'number', 'world', '32', { min: 4, max: 32, restartRequired: false }),
  def('tick-distance', 'Tick distance', 'How many chunks around players are simulated.', 'number', 'world', '4', { min: 4, max: 12 }),
  def('enable-lan-visibility', 'LAN visibility', 'Show the server to players on the same network.', 'boolean', 'network', 'true', { restartRequired: false }),
  def('compression-threshold', 'Compression threshold', 'Packet size above which packets are compressed.', 'number', 'network', '1', { min: 0, max: 65535 }),
  def('compression-algorithm', 'Compression algorithm', 'Compression algorithm used for network packets.', 'enum', 'network', 'zlib', { options: ['zlib', 'snappy'] }),
  def('texturepack-required', 'Require resource pack', 'Kick players who decline the resource pack.', 'boolean', 'advanced', 'false', { restartRequired: false }),
  def('content-log-file-enabled', 'Content log file', 'Write content log messages to a file.', 'boolean', 'advanced', 'false', { restartRequired: false }),
  def('content-log-level', 'Content log level', 'Minimum content log level.', 'enum', 'advanced', 'info', { options: ['error', 'warning', 'info', 'verbose'], restartRequired: false }),
  def('chat-restriction', 'Chat restriction', 'How chat is restricted for players.', 'enum', 'advanced', 'None', { options: ['None', 'Dropped', 'Disabled'], restartRequired: false }),
  def('disable-player-interaction', 'Disable player interaction', 'Stop players from interacting with the world.', 'boolean', 'advanced', 'false', { restartRequired: false }),
  def('server-authoritative-movement-strict', 'Strict movement checks', 'Make the server stricter about player movement corrections.', 'boolean', 'advanced', 'false', { restartRequired: false }),
  def('server-authoritative-dismount-strict', 'Strict dismount checks', 'Validate dismount positions on the server.', 'boolean', 'advanced', 'false', { restartRequired: false }),
  def('server-authoritative-entity-interactions-strict', 'Strict entity interaction checks', 'Validate entity interactions on the server.', 'boolean', 'advanced', 'false', { restartRequired: false }),
  def('disable-persona', 'Disable persona', 'Disable player personas.', 'boolean', 'advanced', 'false', { restartRequired: false }),
  def('disable-custom-skins', 'Disable custom skins', 'Disable custom player skins.', 'boolean', 'advanced', 'false', { restartRequired: false }),
  def('block-network-ids-are-hashes', 'Network IDs are hashes', 'Use hashes for block and item network IDs.', 'boolean', 'advanced', 'true', { restartRequired: false }),
  def('client-side-chunk-generation-enabled', 'Client-side chunk generation', 'Let clients generate chunks.', 'boolean', 'advanced', 'true', { restartRequired: false }),
  def('server-build-radius-ratio', 'Server build radius', 'Limit the build radius for players. Use "Disabled" or a value from 0.0 to 1.0.', 'string', 'advanced', 'Disabled', { restartRequired: false }),
];

const DEF_BY_KEY = new Map(PROPERTY_DEFINITIONS.map((d) => [d.key, d]));
const BEDROCK_DEF_BY_KEY = new Map(BEDROCK_PROPERTY_DEFINITIONS.map((d) => [d.key, d]));

export function getPropertyDefinition(key: string, edition: 'java' | 'bedrock' = 'java'): PropertyDefInternal | null {
  if (edition === 'bedrock') return BEDROCK_DEF_BY_KEY.get(key) ?? DEF_BY_KEY.get(key) ?? null;
  return DEF_BY_KEY.get(key) ?? null;
}

export function defaultProperties(edition: 'java' | 'bedrock' = 'java'): Record<string, string> {
  const out: Record<string, string> = {};
  const defs = edition === 'bedrock' ? BEDROCK_PROPERTY_DEFINITIONS : PROPERTY_DEFINITIONS;
  for (const d of defs) out[d.key] = d.defaultValue;
  return out;
}

function unescapeValue(value: string): string {
  return value.replace(/\\([:=#!\\ ])/g, '$1').replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

function escapeValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n');
}

export interface ParsedProperties {
  values: Record<string, string>;
  keys: string[];
  entries: Array<{ key: string; value: string; line: number }>;
  eol: string;
}

export function parsePropertiesText(text: string): ParsedProperties {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const values: Record<string, string> = {};
  const keys: string[] = [];
  const entries: Array<{ key: string; value: string; line: number }> = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const trimmed = raw.trimStart();
    if (trimmed === '' || trimmed.startsWith('#') || trimmed.startsWith('!')) continue;
    // Find the first unescaped separator (=, : or whitespace).
    let sepIndex = -1;
    for (let j = 0; j < raw.length; j++) {
      const ch = raw[j]!;
      if (ch === '\\') {
        j++;
        continue;
      }
      if (ch === '=' || ch === ':' || ch === ' ' || ch === '\t') {
        sepIndex = j;
        break;
      }
    }
    const key = (sepIndex === -1 ? raw : raw.slice(0, sepIndex)).trim();
    if (!key) continue;
    // Java properties syntax: whitespace can act as separator, optionally followed by = or :.
    let valueStart = raw.length;
    if (sepIndex !== -1) {
      let k = sepIndex;
      if (raw[k] === ' ' || raw[k] === '\t') {
        while (k < raw.length && (raw[k] === ' ' || raw[k] === '\t')) k++;
        if (k < raw.length && (raw[k] === '=' || raw[k] === ':')) {
          k++;
          while (k < raw.length && (raw[k] === ' ' || raw[k] === '\t')) k++;
        }
      } else {
        k++;
        while (k < raw.length && (raw[k] === ' ' || raw[k] === '\t')) k++;
      }
      valueStart = k;
    }
    let valuePart = unescapeValue(raw.slice(valueStart));
    values[key] = valuePart;
    if (!keys.includes(key)) keys.push(key);
    entries.push({ key, value: valuePart, line: i });
  }
  return { values, keys, entries, eol };
}

export function validatePropertyValue(key: string, value: string, edition: 'java' | 'bedrock' = 'java'): string {
  const d = getPropertyDefinition(key, edition);
  const clean = String(value).replace(/[\r\n\0]/g, '').trim();
  if (!d) {
    if (clean.length > 2000) throw err.invalid(`The value for ${key} is too long.`);
    return clean;
  }
  switch (d.type) {
    case 'boolean':
      if (clean !== 'true' && clean !== 'false') throw err.invalid(`${d.label} must be "true" or "false".`);
      return clean;
    case 'number': {
      const n = Number(clean);
      if (clean === '' || !Number.isFinite(n) || !Number.isInteger(n)) throw err.invalid(`${d.label} must be a whole number.`);
      if (d.min !== undefined && n < d.min) throw err.invalid(`${d.label} must be at least ${d.min}.`);
      if (d.max !== undefined && n > d.max) throw err.invalid(`${d.label} must be at most ${d.max}.`);
      return String(n);
    }
    case 'enum':
      if (d.options && !d.options.includes(clean)) {
        throw err.invalid(`${d.label} must be one of: ${d.options.join(', ')}.`);
      }
      return clean;
    default:
      if (clean.length > 500) throw err.invalid(`${d.label} is too long (maximum 500 characters).`);
      return clean;
  }
}

/** Sets values while preserving comments, unknown keys, key order and line endings. */
export function setPropertiesText(text: string, changes: Record<string, string>, edition: 'java' | 'bedrock' = 'java'): string {
  const parsed = parsePropertiesText(text);
  const eol = parsed.eol;
  const lines = text.split(/\r?\n/);
  const pending = new Map<string, string>();
  for (const [key, value] of Object.entries(changes)) {
    if (!/^[A-Za-z0-9._-]{1,100}$/.test(key)) throw err.invalid(`The property name "${key}" is not valid.`);
    pending.set(key, validatePropertyValue(key, value, edition));
  }
  const seenKeys = new Set<string>();
  for (const entry of parsed.entries) {
    const newValue = pending.get(entry.key);
    if (newValue === undefined) continue;
    lines[entry.line] = `${entry.key}=${escapeValue(newValue)}`;
    seenKeys.add(entry.key);
  }
  for (const [key, value] of pending) {
    if (!seenKeys.has(key)) lines.push(`${key}=${escapeValue(value)}`);
  }
  // Keep a trailing newline when the original had one.
  let out = lines.join(eol);
  if (text.endsWith('\n') && !out.endsWith('\n')) out += eol;
  return out;
}

export function buildPropertiesView(filePath: string, raw: string, edition: 'java' | 'bedrock' = 'java'): PropertiesView {
  const parsed = parsePropertiesText(raw);
  const values = defaultProperties(edition);
  const defs = edition === 'bedrock' ? BEDROCK_PROPERTY_DEFINITIONS : PROPERTY_DEFINITIONS;
  const known = edition === 'bedrock' ? new Set([...defs.map((d) => d.key), ...PROPERTY_DEFINITIONS.map((d) => d.key)]) : new Set(defs.map((d) => d.key));
  for (const [key, value] of Object.entries(parsed.values)) {
    if (key in values) values[key] = value;
  }
  // Sensitive or non-friendly standard keys still show their actual value if present.
  for (const [key, value] of Object.entries(parsed.values)) {
    if (!(key in values)) continue;
    values[key] = value;
  }
  const unknownKeys = parsed.keys.filter((k) => !known.has(k));
  return {
    path: filePath,
    raw,
    values,
    unknownKeys,
    definitions: defs.map((d) => ({
      key: d.key,
      label: d.label,
      description: d.description,
      type: d.type,
      options: d.options,
      min: d.min,
      max: d.max,
      group: d.group,
      restartRequired: d.restartRequired,
    })),
  };
}

/** A minimal new server.properties for freshly installed servers. */
export function initialProperties(port: number, motd: string, levelName = 'world', maxPlayers = 20): string {
  const safeMotd = motd.replace(/[\r\n]/g, ' ').trim() || 'A Minecraft Server';
  return [
    '#Minecraft server properties',
    '#Created by Noma Server Manager',
    `motd=${safeMotd}`,
    `server-port=${port}`,
    `max-players=${maxPlayers}`,
    'online-mode=true',
    'white-list=false',
    `level-name=${levelName}`,
    'enable-rcon=false',
    '',
  ].join('\n');
}

export function ensureEulaText(accepted: boolean): string {
  return [
    '#By changing the setting below to TRUE you are indicating your agreement to our EULA (https://aka.ms/MinecraftEULA).',
    `eula=${accepted ? 'true' : 'false'}`,
    '',
  ].join('\n');
}

export function isEulaAcceptedText(text: string): boolean {
  const parsed = parsePropertiesText(text);
  return (parsed.values.eula ?? '').toLowerCase() === 'true';
}
