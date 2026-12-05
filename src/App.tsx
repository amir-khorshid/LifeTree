import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent } from 'react';
import {
  ReactFlow,
  Background,
  BackgroundVariant,
  Controls,
  BaseEdge,
  Handle,
  Position,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
} from '@xyflow/react';
import { displayLinks, junctions, regions, skills, type Skill, type SkillKind, type Status } from './skillData';
import '@xyflow/react/dist/style.css';
import { makeBackup, parseBackup, MAX_BACKUP_BYTES, type BackupData, type LifeTreeBackup } from './backup';

// Keep the v0.2 / v0.3 storage key so existing progress stays intact.
const STORAGE_KEY = 'lifetree-progress-v1';
const COLLAPSED_KEY = 'lifetree-collapsed-v1';
const CUSTOM_CONNECTIONS_KEY = 'lifetree-custom-connections-v1';
const VIEW_KEY = 'lifetree-view-v1';

function readViewSetting(key: 'showLabels' | 'showAllConnections'): boolean {
  try { return JSON.parse(localStorage.getItem(VIEW_KEY) ?? '{}')?.[key] === true; }
  catch { return false; }
}
const skillsById = new Map(skills.map((skill) => [skill.id, skill]));

// Optional thematic connections: unlike parent links, these cross regions.
// They neither unlock skills nor change their progression states.
const suggestedConnections: [string, string][] = [
  ['electronics', 'automation'],
  ['stm32', 'automation'],
  ['programming', 'linux'],
  ['git', 'prototyping'],
  ['mechanicalcad', 'printing'],
  ['pcb', 'soldering'],
  ['networking', 'security'],
  ['linux', 'servers'],
  ['budgeting', 'entrepreneurship'],
  ['nutrition', 'cooking'],
  ['recovery', 'strength'],
  ['criticalthinking', 'decisionmaking'],
  ['communication', 'speaking'],
  ['firstaid', 'safetyawareness'],
  ['photography', 'travelplanning'],
];

// Each undirected pair has one stable canonical ID.
function connectionKey(a: string, b: string): string {
  return [a, b].sort().join('::');
}

const defaultConnections = suggestedConnections
  .filter(([a, b]) => a !== b && skillsById.has(a) && skillsById.has(b))
  .map(([a, b]) => connectionKey(a, b));
const defaultConnectionSet = new Set(defaultConnections);

function getConnectionEndpoints(key: string): [string, string] {
  const [source, target] = key.split('::');
  return [source, target];
}


// A skill can be collapsed only if it has descendants.
const childrenById = new Map<string, string[]>();
for (const skill of skills) {
  if (!skill.parent) continue;
  const children = childrenById.get(skill.parent) ?? [];
  children.push(skill.id);
  childrenById.set(skill.parent, children);
}
const collapsibleIds = new Set(
  skills.filter((skill) => skill.id !== 'you' && childrenById.has(skill.id))
    .map((skill) => skill.id)
);

function getAncestors(id: string): string[] {
  const ancestorIds: string[] = [];
  let parentId = skillsById.get(id)?.parent;
  while (parentId) {
    ancestorIds.push(parentId);
    parentId = skillsById.get(parentId)?.parent;
  }
  return ancestorIds;
}

function getDescendantCount(id: string): number {
  let count = 0;
  const queue = [...(childrenById.get(id) ?? [])];
  while (queue.length) {
    const nextId = queue.pop()!;
    count += 1;
    queue.push(...(childrenById.get(nextId) ?? []));
  }
  return count;
}

const statusOptions: { id: Status; label: string; color: string }[] = [
  { id: 'unexplored', label: 'Unexplored', color: '#64748b' },
  { id: 'learning', label: 'Learning', color: '#38bdf8' },
  { id: 'practiced', label: 'Practiced', color: '#f59e0b' },
  { id: 'proficient', label: 'Proficient', color: '#22c55e' },
  { id: 'mastered', label: 'Mastered', color: '#a855f7' },
];

const statusColor: Record<Status, string> = Object.fromEntries(
  statusOptions.map(({ id, color }) => [id, color])
) as Record<Status, string>;

type SkillNodeData = {
  label: string;
  icon: string;
  kind: SkillKind | 'junction';
  color: string;
  status: Status;
  highlighted: boolean;
  hasChildren: boolean;
  collapsed: boolean;
  descendants: number;
  onToggle: (id: string) => void;
};

type SkillNodeType = Node<SkillNodeData, 'skill'>;

function SkillNode({ id, data }: NodeProps<SkillNodeType>) {
  const diameter = data.kind === 'junction' ? 12 : data.kind === 'root' ? 96 : data.kind === 'category' ? 66 : data.hasChildren ? 50 : 36;
  const ringColor = data.status !== 'unexplored'
    ? statusColor[data.status]
    : data.kind === 'skill' ? '#66758b' : data.color;

  const style = {
    '--diameter': `${diameter}px`,
    width: diameter,
    height: diameter,
    '--ring-color': ringColor,
    '--region-color': data.color,
  } as CSSProperties;

  const anchorStyle = { top: diameter / 2, left: '50%' };

  return (
    <div className={`skill-node ${data.kind} ${data.hasChildren ? 'branch-hub' : 'minor-node'} ${data.highlighted ? 'highlighted' : ''} ${data.status !== 'unexplored' ? 'tracked' : ''}`} style={style} title={data.kind === 'junction' ? undefined : data.label}>
      <Handle type="target" position={Position.Top} className="skill-anchor" style={anchorStyle} />
      <div className="skill-circle">
        <span className="skill-icon">{data.icon}</span>
      </div>
      {data.kind !== 'junction' && <div className="skill-label">{data.label}</div>}
      {data.hasChildren && (
        <button
          className={`branch-toggle nodrag nopan ${data.collapsed ? 'is-collapsed' : ''}`}
          type="button"
          title={`${data.collapsed ? 'Expand' : 'Collapse'} ${data.label} (${data.descendants} descendant skills)`}
          aria-label={`${data.collapsed ? 'Expand' : 'Collapse'} ${data.label} branch`}
          aria-expanded={!data.collapsed}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            data.onToggle(id);
          }}
        >
          {data.collapsed ? '+' : '−'}
        </button>
      )}
      <Handle type="source" position={Position.Top} className="skill-anchor" style={anchorStyle} />
    </div>
  );
}

// A gently curved route uses center anchors, not top/bottom port tangents.
function RouteEdge({ id, sourceX, sourceY, targetX, targetY, style, data }: EdgeProps) {
  const bend = typeof data?.bend === 'number' ? data.bend : 0;
  const dx = targetX - sourceX;
  const dy = targetY - sourceY;
  const cx = (sourceX + targetX) / 2 - dy * bend;
  const cy = (sourceY + targetY) / 2 + dx * bend;
  const path = `M ${sourceX} ${sourceY} Q ${cx} ${cy} ${targetX} ${targetY}`;
  return <BaseEdge id={id} path={path} style={style} />;
}

const nodeTypes = { skill: SkillNode };
const edgeTypes = { route: RouteEdge };

function getSkillPath(skill: Skill): string {
  const names = [skill.label];
  let parentId = skill.parent;
  while (parentId && parentId !== 'you') {
    const parent = skillsById.get(parentId);
    if (!parent) break;
    names.unshift(parent.label);
    parentId = parent.parent;
  }
  return names.join(' / ');
}

export default function App() {
  const [progress, setProgress] = useState<Record<string, Status>>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return saved ? JSON.parse(saved) as Record<string, Status> : {};
    } catch {
      return {};
    }
  });
  const [collapsedIds, setCollapsedIds] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]') as unknown;
      return Array.isArray(saved)
        ? saved.filter((id): id is string => typeof id === 'string' && collapsibleIds.has(id))
        : [];
    } catch {
      return [];
    }
  });
  const [customConnections, setCustomConnections] = useState<string[]>(() => {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(CUSTOM_CONNECTIONS_KEY) ?? '[]');
      return Array.isArray(stored) ? Array.from(new Set(stored.filter((key): key is string => {
        if (typeof key !== 'string') return false;
        const parts = key.split('::');
        return parts.length === 2 && parts[0] !== parts[1] &&
          skillsById.has(parts[0]) && skillsById.has(parts[1]) &&
          key === connectionKey(parts[0], parts[1]);
      }))) : [];
    } catch { return []; }
  });
  const [showAllConnections, setShowAllConnections] = useState(() => readViewSetting('showAllConnections'));
  const [showLabels, setShowLabels] = useState(() => readViewSetting('showLabels'));
  const [connectionTarget, setConnectionTarget] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [focusRegionId, setFocusRegionId] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [activeResult, setActiveResult] = useState(0);
  const flowRef = useRef<ReactFlowInstance<SkillNodeType, Edge> | null>(null);

  const [backupPreview, setBackupPreview] = useState<LifeTreeBackup | null>(null);
  const [backupMessage, setBackupMessage] = useState('');
  const [backupError, setBackupError] = useState('');
  const [storageError, setStorageError] = useState(false);
  const backupDialog = useRef<HTMLDialogElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const readRequest = useRef(0);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify(collapsedIds));
      localStorage.setItem(CUSTOM_CONNECTIONS_KEY, JSON.stringify(customConnections));
      localStorage.setItem(VIEW_KEY, JSON.stringify({ showLabels, showAllConnections }));
      setStorageError(false);
    } catch {
      setStorageError(true);
    }
  }, [progress, collapsedIds, customConnections, showLabels, showAllConnections]);

  function currentBackupData(): BackupData {
    return { progress, collapsedIds, customConnections, view: { showLabels, showAllConnections } };
  }

  function exportBackup() {
    setBackupError('');
    setBackupMessage('');
    try {
      const backup = makeBackup(currentBackupData());
      const blob = new Blob([JSON.stringify(backup, null, 2) + '\n'], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `lifetree-backup-${backup.exportedAt.replace(/[:.]/g, '-')}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setBackupMessage('Backup download requested. Keep the JSON file somewhere safe.');
    } catch (error) {
      setBackupError(error instanceof Error ? error.message : 'Could not export this backup.');
    }
  }

  function clearBackupPreview() {
    readRequest.current += 1;
    setBackupPreview(null);
    if (fileInput.current) fileInput.current.value = '';
  }

  function openBackupDialog() {
    clearBackupPreview();
    setBackupError('');
    setBackupMessage('');
    backupDialog.current?.showModal();
  }

  async function readBackup(file: File | undefined) {
    const request = ++readRequest.current;
    setBackupPreview(null);
    setBackupError('');
    setBackupMessage('');
    if (!file) return;
    try {
      if (file.size > MAX_BACKUP_BYTES) throw new Error('Backup is too large (maximum 1 MB).');
      const backup = parseBackup(await file.text());
      if (request !== readRequest.current) return;
      setBackupPreview(backup);
    } catch (error) {
      if (request !== readRequest.current) return;
      setBackupError(error instanceof Error ? error.message : 'Could not read this file.');
    }
  }

  function restoreBackup() {
    if (!backupPreview) return;
    const data = backupPreview.data;
    setProgress(data.progress);
    setCollapsedIds(data.collapsedIds);
    setCustomConnections(data.customConnections);
    setShowLabels(data.view.showLabels);
    setShowAllConnections(data.view.showAllConnections);
    setFocusRegionId(null);
    setSelectedId(null);
    setConnectionTarget('');
    setSearchTerm('');
    setSearchOpen(false);
    setActiveResult(0);
    clearBackupPreview();
    setBackupError('');
    setBackupMessage('Backup restored to the tree.');
    requestAnimationFrame(() => requestAnimationFrame(() => {
      void flowRef.current?.fitView({ padding: 0.16, maxZoom: 0.9, duration: 650 });
    }));
  }

  const connectionKeys = useMemo(() => Array.from(new Set([...defaultConnections, ...customConnections])), [customConnections]);
  const collapsed = useMemo(() => new Set(collapsedIds), [collapsedIds]);
  const hiddenIds = useMemo(() => new Set(
    skills.filter((skill) => {
      const ancestors = getAncestors(skill.id);
      const folded = ancestors.some((id) => collapsed.has(id));
      const outsideFocus = focusRegionId !== null &&
        skill.id !== focusRegionId && !ancestors.includes(focusRegionId);
      return folded || outsideFocus;
    }).map((skill) => skill.id)
  ), [collapsed, focusRegionId]);

  // Junctions are visual-only and are not part of progress or search.
  const hiddenJunctions = useMemo(() => new Set(junctions
    .filter(junction => focusRegionId !== null || junction.regions.every(id => hiddenIds.has(id)))
    .map(junction => junction.id)), [focusRegionId, hiddenIds]);

  const toggleBranch = useCallback((id: string) => {
    if (!collapsibleIds.has(id)) return;
    setCollapsedIds((current) => current.includes(id)
      ? current.filter((entry) => entry !== id)
      : [...current, id]
    );
    // A collapsed branch's children should not remain selected invisibly.
    setSelectedId((current) => current && getAncestors(current).includes(id) ? id : current);
  }, []);

  const nodes = useMemo<SkillNodeType[]>(() => [...skills.map((skill): SkillNodeType => ({
    id: skill.id,
    type: 'skill',
    position: { x: skill.x, y: skill.y },
    data: {
      label: skill.label,
      icon: skill.icon,
      kind: skill.kind,
      color: skill.color,
      status: progress[skill.id] ?? 'unexplored',
      highlighted: selectedId === skill.id,
      hasChildren: collapsibleIds.has(skill.id),
      collapsed: collapsed.has(skill.id),
      descendants: getDescendantCount(skill.id),
      onToggle: toggleBranch,
    },
    hidden: hiddenIds.has(skill.id),
    draggable: false,
    selectable: skill.id !== 'you',
  })), ...junctions.map((junction): SkillNodeType => ({
    id: junction.id,
    type: 'skill',
    position: { x: junction.x, y: junction.y },
    data: { label: '', icon: '', kind: 'junction', color: '#817866', status: 'unexplored',
      highlighted: false, hasChildren: false, collapsed: false, descendants: 0, onToggle: toggleBranch },
    hidden: hiddenJunctions.has(junction.id), draggable: false, selectable: false, focusable: false,
  }))], [progress, selectedId, collapsed, hiddenIds, hiddenJunctions, toggleBranch]);

  const relatedConnections = useMemo(() => selectedId ? connectionKeys
    .filter((key) => getConnectionEndpoints(key).includes(selectedId))
    .map((key) => {
      const [a, b] = getConnectionEndpoints(key);
      return { key, other: skillsById.get(a === selectedId ? b : a)!, custom: customConnections.includes(key) };
    }) : [], [selectedId, connectionKeys, customConnections]);

  const edges = useMemo<Edge[]>(() => [
    ...displayLinks.map((link): Edge => {
      const sourceStatus = progress[link.source] ?? 'unexplored';
      const targetStatus = progress[link.target] ?? 'unexplored';
      const bothTracked = sourceStatus !== 'unexplored' && targetStatus !== 'unexplored';
      const status = targetStatus !== 'unexplored' ? targetStatus : sourceStatus;
      const bridge = link.kind === 'bridge';
      return {
        id: `path-${link.source}-${link.target}`,
        source: link.source,
        target: link.target,
        type: 'route',
        data: { bend: link.bend ?? 0 },
        hidden: hiddenIds.has(link.source) || hiddenIds.has(link.target) ||
          hiddenJunctions.has(link.source) || hiddenJunctions.has(link.target),
        style: {
          stroke: bothTracked ? '#dfc58b' : status === 'unexplored' ? '#777061' : statusColor[status],
          strokeWidth: status === 'unexplored' ? (bridge ? 1.4 : 1.8) : 2.8,
          opacity: status === 'unexplored' ? (bridge ? 0.48 : 0.74) : 0.92,
          strokeLinecap: 'round',
        },
      };
    }),
    ...connectionKeys
      .filter((key) => {
        const [a, b] = getConnectionEndpoints(key);
        return !hiddenIds.has(a) && !hiddenIds.has(b) &&
          (showAllConnections || selectedId === a || selectedId === b);
      })
      .map((key): Edge => {
        const [source, target] = getConnectionEndpoints(key);
        const selectedConnection = selectedId === source || selectedId === target;
        return {
          id: `related-${key}`,
          source, target,
          type: 'route',
          data: { bend: 0.16 },
          zIndex: selectedConnection ? 5 : -1,
          style: {
            stroke: selectedConnection ? '#e9be69' : '#aa8c58',
            strokeWidth: selectedConnection ? 2.8 : 1.25,
            strokeDasharray: '7 5',
            opacity: selectedConnection ? 0.92 : 0.28,
          },
        };
      }),
  ], [progress, hiddenIds, hiddenJunctions, connectionKeys, showAllConnections, selectedId]);

  const searchResults = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    if (!term) return [];
    return skills
      .filter((skill) => skill.id !== 'you' && (
        skill.label.toLowerCase().includes(term) ||
        getSkillPath(skill).toLowerCase().includes(term)
      ))
      .sort((a, b) => {
        const aStarts = a.label.toLowerCase().startsWith(term) ? 0 : 1;
        const bStarts = b.label.toLowerCase().startsWith(term) ? 0 : 1;
        return aStarts - bStarts || a.label.localeCompare(b.label);
      })
      .slice(0, 8);
  }, [searchTerm]);

  const selected = selectedId ? skillsById.get(selectedId) : undefined;
  const selectedStatus = selected ? (progress[selected.id] ?? 'unexplored') : 'unexplored';
  const trackedCount = skills.filter(
    (skill) => skill.id !== 'you' && progress[skill.id] && progress[skill.id] !== 'unexplored'
  ).length;
  const visibleCount = skills.filter((skill) => skill.id !== 'you' && !hiddenIds.has(skill.id)).length;

  function updateStatus(status: Status) {
    if (!selectedId) return;
    setProgress((current) => ({ ...current, [selectedId]: status }));
  }

  function focusSkill(skill: Skill) {
    // Search also finds hidden skills. Reveal their ancestors before navigating.
    const ancestors = new Set(getAncestors(skill.id));
    setFocusRegionId(null);
    setCollapsedIds((current) => current.filter((id) => !ancestors.has(id)));
    setSelectedId(skill.id);
    setSearchTerm('');
    setSearchOpen(false);
    setActiveResult(0);
    // With nodeOrigin={[0.5, 0.5]}, skill.x/y are the node centers.
    void flowRef.current?.setCenter(skill.x, skill.y, { zoom: 1.15, duration: 650 });
  }

  function resetView() {
    setFocusRegionId(null);
    setCollapsedIds([]);
    setSelectedId(null);
    setSearchTerm('');
    setSearchOpen(false);
    // Wait for newly revealed nodes to mount before fitting the whole map.
    requestAnimationFrame(() => {
      void flowRef.current?.fitView({ padding: 0.12, maxZoom: 0.85, duration: 650 });
    });
  }

  function fitVisible() {
    void flowRef.current?.fitView({ padding: 0.15, maxZoom: 1.15, duration: 650 });
  }

  function focusRegion(skill: Skill) {
    let current: Skill | undefined = skill;
    while (current && current.parent && current.parent !== 'you') {
      current = skillsById.get(current.parent);
    }
    if (!current || current.id === 'you') return;
    setFocusRegionId(current.id);
    setCollapsedIds((ids) => ids.filter((id) => id !== current!.id));
    requestAnimationFrame(() => requestAnimationFrame(() => {
      void flowRef.current?.fitView({ padding: 0.2, maxZoom: 1.1, duration: 650 });
    }));
  }

  function showAllRegions() {
    setFocusRegionId(null);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      void flowRef.current?.fitView({ padding: 0.16, maxZoom: 0.9, duration: 650 });
    }));
  }

  function handleSearchKeys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' && searchResults.length) {
      event.preventDefault();
      setSearchOpen(true);
      setActiveResult((index) => Math.min(index + 1, searchResults.length - 1));
    } else if (event.key === 'ArrowUp' && searchResults.length) {
      event.preventDefault();
      setActiveResult((index) => Math.max(index - 1, 0));
    } else if (event.key === 'Enter' && searchResults.length) {
      event.preventDefault();
      focusSkill(searchResults[Math.min(activeResult, searchResults.length - 1)]);
      event.currentTarget.blur();
    } else if (event.key === 'Escape') {
      setSearchOpen(false);
      event.currentTarget.blur();
    }
  }

  return (
    <div className={`app ${showLabels ? 'show-skill-labels' : ''}`}>
      <ReactFlow<SkillNodeType, Edge>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        nodeOrigin={[0.5, 0.5]}
        colorMode="dark"
        fitView
        fitViewOptions={{ padding: 0.16, maxZoom: 0.9 }}
        minZoom={0.14}
        maxZoom={2.5}
        nodesDraggable={false}
        nodesConnectable={false}
        edgesFocusable={false}
        edgesReconnectable={false}
        onInit={(instance) => { flowRef.current = instance; }}
        onNodeClick={(_, node) => {
          if (node.id !== 'you' && skillsById.has(node.id)) {
            setSelectedId(node.id);
            setSearchOpen(false);
          }
        }}
        onPaneClick={() => {
          setSelectedId(null);
          setSearchOpen(false);
        }}
      >
        <Background variant={BackgroundVariant.Dots} color="#25262c" gap={38} size={0.7} />
        <Controls />
      </ReactFlow>

      <header className="header">
        <h1>LIFETREE <span>v0.10</span></h1>
        <p>{trackedCount} / {skills.length - 1} skills tracked</p>
        <p className="hint">Linked constellations · Scroll to zoom · Drag to explore</p>
        <p className="hint">Solid paths group skills. Dashed gold links are related skills.</p>
        {storageError && <p className="storage-warning" role="alert">Browser storage unavailable. Export a backup before closing.</p>}

        <div className="search-area">
          <div className="search-row">
            <input
              className="skill-search"
              type="search"
              value={searchTerm}
              placeholder="Find a skill..."
              aria-label="Find a skill"
              autoComplete="off"
              onChange={(event) => {
                setSearchTerm(event.target.value);
                setSearchOpen(true);
                setActiveResult(0);
              }}
              onFocus={() => setSearchOpen(true)}
              onKeyDown={handleSearchKeys}
            />
            <button className="reset-view" type="button" onClick={resetView}>
              View all
            </button>
          </div>
          <div className="branch-toolbar">
            <button type="button" onClick={() => setCollapsedIds(regions.map((region) => region.id))}>
              Collapse regions
            </button>
            <button type="button" onClick={() => setCollapsedIds([])}>
              Expand all
            </button>
            <button type="button" onClick={fitVisible}>
              Fit visible
            </button>
            <button type="button" className={showAllConnections ? 'active-filter' : ''}
              aria-pressed={showAllConnections}
              onClick={() => setShowAllConnections((value) => !value)}>
              {showAllConnections ? 'Hide all links' : 'Show all links'}
            </button>
            <button type="button" aria-pressed={showLabels} onClick={() => setShowLabels(value => !value)}>
              {showLabels ? 'Hide skill labels' : 'Show skill labels'}
            </button>
            <button type="button" onClick={openBackupDialog}>Backup / Restore</button>
            {focusRegionId && (
              <button type="button" onClick={showAllRegions}>
                Show all regions
              </button>
            )}
          </div>
          <p className="visible-count">{visibleCount} of {skills.length - 1} skill nodes visible{focusRegionId ? ' · Focus mode' : ''}</p>

          {searchOpen && searchTerm.trim() && (
            <div className="search-results" role="listbox" aria-label="Matching skills">
              {searchResults.length ? searchResults.map((skill, index) => (
                <button
                  className={`search-result ${index === activeResult ? 'search-result-active' : ''}`}
                  key={skill.id}
                  type="button"
                  role="option"
                  aria-selected={index === activeResult}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => focusSkill(skill)}
                >
                  <span className="result-icon">{skill.icon}</span>
                  <span className="result-text">
                    <strong>{skill.label}</strong>
                    <small>{getSkillPath(skill)}</small>
                  </span>
                  <span
                    className="result-status"
                    title={progress[skill.id] ?? 'unexplored'}
                    style={{ background: statusColor[progress[skill.id] ?? 'unexplored'] }}
                  />
                </button>
              )) : (
                <p className="no-results">No matching skills yet.</p>
              )}
            </div>
          )}
        </div>

        <div className="region-legend">
          {regions.map((region) => (
            <span key={region.id}>
              <i style={{ background: region.color }} />{region.label}
            </span>
          ))}
        </div>
      </header>

      <dialog ref={backupDialog} className="backup-dialog" aria-labelledby="backup-title" onClose={clearBackupPreview}>
        <div className="backup-heading">
          <div><p className="backup-kicker">LIFETREE · DATA</p><h2 id="backup-title">Backup &amp; restore</h2></div>
          <button type="button" className="backup-close" aria-label="Close backup dialog" onClick={() => backupDialog.current?.close()}>×</button>
        </div>
        <p>Your data stays on your device. Download a JSON backup to keep a copy or move it to another browser.</p>
        <div className="backup-section">
          <h3>Export current data</h3>
          <p>{trackedCount} tracked skills · {customConnections.length} custom links · {collapsedIds.length} collapsed branches</p>
          <button type="button" className="backup-primary" onClick={exportBackup}>Download JSON backup</button>
        </div>
        <div className="backup-section">
          <h3>Restore from backup</h3>
          <p>Choose a LifeTree JSON backup. Nothing changes until you confirm.</p>
          <label htmlFor="backup-file" className="backup-file-label">Backup file (JSON, up to 1 MB)</label>
          <input ref={fileInput} id="backup-file" className="backup-file" type="file" accept=".json,application/json" onChange={event => { void readBackup(event.target.files?.[0]); }} />
          {backupPreview && <div className="backup-preview">
            <h4>Backup preview</h4>
            <p>LifeTree v{backupPreview.appVersion} · {new Date(backupPreview.exportedAt).toLocaleString()}</p>
            <dl>
              <div><dt>Tracked skills</dt><dd>{Object.values(backupPreview.data.progress).filter(status => status !== 'unexplored').length}</dd></div>
              <div><dt>Custom connections</dt><dd>{backupPreview.data.customConnections.length}</dd></div>
              <div><dt>Collapsed branches</dt><dd>{backupPreview.data.collapsedIds.length}</dd></div>
            </dl>
            <p className="backup-warning">Restoring replaces all current skill statuses, custom links, and saved tree settings. Download your current backup first if you want to keep it.</p>
            <div className="backup-actions">
              <button type="button" className="backup-secondary" onClick={clearBackupPreview}>Cancel import</button>
              <button type="button" className="backup-restore" onClick={restoreBackup}>Replace current data</button>
            </div>
          </div>}
        </div>
        {backupError && <p className="backup-error" role="alert">{backupError}</p>}
        {backupMessage && <p className="backup-message" role="status">{backupMessage}</p>}
        {storageError && <p className="backup-error" role="alert">Browser storage could not save all changes. Export a backup before closing this page.</p>}
      </dialog>

      {selected && (
        <aside className="skill-panel">
          <button className="close-button" onClick={() => setSelectedId(null)} aria-label="Close">×</button>
          <div className="panel-icon">{selected.icon}</div>
          <h2>{selected.label}</h2>
          <p className="panel-path">{getSkillPath(selected)}</p>
          {collapsibleIds.has(selected.id) && (
            <button
              className="panel-branch-button"
              type="button"
              onClick={() => toggleBranch(selected.id)}
              aria-expanded={!collapsed.has(selected.id)}
            >
              {collapsed.has(selected.id) ? '＋ Expand' : '− Collapse'} branch
              <small>{getDescendantCount(selected.id)} descendant skills</small>
            </button>
          )}
          <button
            type="button"
            className="panel-focus-button"
            onClick={() => focusRegion(selected)}
          >
            ◎ Focus this region
          </button>
          <section className="related-skills">
            <h3>Related skills <span>{relatedConnections.length}</span></h3>
            <p>Gold links connect skills across different branches without changing their levels.</p>
            {relatedConnections.length ? relatedConnections.map(({ key, other, custom }) => (
              <div className="related-entry" key={key}>
                <button type="button" className="related-jump" onClick={() => focusSkill(other)}
                  title={`Go to ${other.label}`}>
                  <span>{other.icon}</span> {other.label} ↗
                </button>
                {custom && <button className="related-remove" type="button"
                  aria-label={`Remove connection to ${other.label}`}
                  title="Remove your connection"
                  onClick={() => setCustomConnections((current) => current.filter((item) => item !== key))}>×</button>}
              </div>
            )) : <p className="related-empty">No connections yet.</p>}
            <label className="related-label" htmlFor="connection-target">Connect to another skill</label>
            <div className="related-create">
              <select id="connection-target" value={connectionTarget}
                onChange={(event) => setConnectionTarget(event.target.value)}>
                <option value="">Choose skill...</option>
                {skills.filter((skill) => skill.id !== 'you' && skill.id !== selected.id &&
                  !connectionKeys.includes(connectionKey(skill.id, selected.id)))
                  .sort((a, b) => a.label.localeCompare(b.label))
                  .map((skill) => <option key={skill.id} value={skill.id}>{skill.label} — {getSkillPath(skill)}</option>)}
              </select>
              <button type="button" disabled={!connectionTarget || connectionTarget === selected.id}
                onClick={() => {
                  if (!connectionTarget || connectionTarget === selected.id) return;
                  const key = connectionKey(selected.id, connectionTarget);
                  setCustomConnections((current) => current.includes(key) || defaultConnectionSet.has(key)
                    ? current : [...current, key]);
                  setConnectionTarget('');
                }}>Connect</button>
            </div>
          </section>
          <p className="panel-subtitle">How far along are you?</p>
          <div className="status-options">
            {statusOptions.map((status) => (
              <button
                key={status.id}
                className={`status-button ${selectedStatus === status.id ? 'active' : ''}`}
                onClick={() => updateStatus(status.id)}
              >
                <span className="status-dot" style={{ background: status.color }} />
                {status.label}
                {selectedStatus === status.id && <span className="status-check">✓</span>}
              </button>
            ))}
          </div>
          <p className="save-note">Changes save automatically in this browser.</p>
        </aside>
      )}
    </div>
  );
}
