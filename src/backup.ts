import { skills, type Status } from './skillData';

export const BACKUP_FORMAT = 'lifetree-backup';
export const MAX_BACKUP_BYTES = 1024 * 1024;
const validStatuses = new Set<Status>(['unexplored', 'learning', 'practiced', 'proficient', 'mastered']);
const skillIds = new Set(skills.filter(s => s.id !== 'you').map(s => s.id));
const branchIds = new Set(skills.flatMap(s => s.parent && s.parent !== 'you' ? [s.parent] : []));

export type BackupData = {
  progress: Record<string, Status>;
  collapsedIds: string[];
  customConnections: string[];
  view: { showLabels: boolean; showAllConnections: boolean };
};
export type LifeTreeBackup = {
  format: typeof BACKUP_FORMAT;
  schemaVersion: 1;
  appVersion: string;
  exportedAt: string;
  data: BackupData;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalid(message: string): never { throw new Error(message); }

export function parseBackup(text: string): LifeTreeBackup {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return invalid('This file is not valid JSON.'); }
  if (!isRecord(value) || value.format !== BACKUP_FORMAT) return invalid('This is not a LifeTree backup.');
  if (value.schemaVersion !== 1) return invalid('This backup format version is not supported.');
  if (typeof value.appVersion !== 'string' || typeof value.exportedAt !== 'string' ||
      !Number.isFinite(Date.parse(value.exportedAt))) return invalid('Backup metadata is invalid.');
  const data = value.data;
  if (!isRecord(data) || !isRecord(data.progress) || !Array.isArray(data.collapsedIds) ||
      !Array.isArray(data.customConnections) || !isRecord(data.view)) return invalid('Backup data is incomplete.');
  const progress: Record<string, Status> = {};
  for (const [id, status] of Object.entries(data.progress)) {
    if (!skillIds.has(id)) return invalid(`Unknown skill ID: ${id}. Use a compatible LifeTree version.`);
    if (typeof status !== 'string' || !validStatuses.has(status as Status)) return invalid(`Invalid status for ${id}.`);
    progress[id] = status as Status;
  }
  const collapsedIds: string[] = [];
  for (const id of data.collapsedIds as unknown[]) {
    if (typeof id !== 'string' || !branchIds.has(id)) return invalid('Backup contains an unknown or non-collapsible branch.');
    if (!collapsedIds.includes(id)) collapsedIds.push(id);
  }
  const customConnections: string[] = [];
  for (const key of data.customConnections as unknown[]) {
    if (typeof key !== 'string') return invalid('Backup contains an invalid connection.');
    const parts = key.split('::');
    if (parts.length !== 2 || parts[0] === parts[1] || !skillIds.has(parts[0]) || !skillIds.has(parts[1]) ||
        key !== [...parts].sort().join('::')) return invalid('Backup contains an invalid or unknown skill connection.');
    if (!customConnections.includes(key)) customConnections.push(key);
  }
  if (typeof data.view.showLabels !== 'boolean' || typeof data.view.showAllConnections !== 'boolean')
    return invalid('Backup display settings are invalid.');
  return { format: BACKUP_FORMAT, schemaVersion: 1, appVersion: value.appVersion, exportedAt: value.exportedAt,
    data: { progress, collapsedIds, customConnections,
      view: { showLabels: data.view.showLabels, showAllConnections: data.view.showAllConnections } } };
}

export function makeBackup(data: BackupData): LifeTreeBackup {
  // Validate exports too, so a damaged local save cannot become a misleading backup.
  return parseBackup(JSON.stringify({ format: BACKUP_FORMAT, schemaVersion: 1, appVersion: '0.10',
    exportedAt: new Date().toISOString(), data }));
}
