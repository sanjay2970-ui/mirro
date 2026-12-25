import {
  aiClusterOutputSchema,
  aiCritiqueOutputSchema,
  aiDiagramOutputSchema,
  aiSummaryOutputSchema,
} from './schemas.js';
import { computeBounds } from './crdt.js';
import type { AIOperation, BoardObject } from './types.js';

export interface AIProviderConfig {
  provider?: 'gemini' | 'openai' | 'auto' | 'mock';
  geminiApiKey?: string;
  openaiApiKey?: string;
  model?: string;
}

export interface AICritiqueComment {
  objectId: string | null;
  body: string;
}

export interface AIExecutionResult {
  provider: string;
  summary: string;
  operations: AIOperation[];
  critiqueComments?: AICritiqueComment[];
}

function uid(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}-${Date.now().toString(36)}`;
}

async function callJsonLLM(
  systemPrompt: string,
  userPrompt: string,
  config: AIProviderConfig,
): Promise<{ provider: string; data: unknown } | null> {
  const mode = config.provider ?? 'auto';
  if (mode === 'mock') return null;

  const tryGemini = (mode === 'gemini' || mode === 'auto') && Boolean(config.geminiApiKey);
  const tryOpenAI = (mode === 'openai' || mode === 'auto') && Boolean(config.openaiApiKey);

  if (tryGemini && config.geminiApiKey) {
    try {
      const model = config.model || 'gemini-2.0-flash';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(config.geminiApiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.3 },
        }),
        signal: AbortSignal.timeout(25000),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const raw = json.candidates?.[0]?.content?.parts?.[0]?.text;
        if (raw) {
          return { provider: `gemini:${model}`, data: JSON.parse(raw) };
        }
      }
    } catch {
      // Fall through cleanly to OpenAI or deterministic fallback
    }
  }

  if (tryOpenAI && config.openaiApiKey) {
    try {
      const model = config.model || 'gpt-4o-mini';
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.openaiApiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.3,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
        signal: AbortSignal.timeout(25000),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const raw = json.choices?.[0]?.message?.content;
        if (raw) {
          return { provider: `openai:${model}`, data: JSON.parse(raw) };
        }
      }
    } catch {
      // Fall through cleanly to deterministic fallback
    }
  }

  return null;
}

const THEME_RULES: Array<{ label: string; color: string; stroke: string; keywords: string[] }> = [
  {
    label: 'Performance & Reliability',
    color: '#DCFCE7',
    stroke: '#16A34A',
    keywords: ['slow', 'fast', 'latency', 'perf', 'cache', 'scale', 'load', 'uptime', 'bug', 'crash', 'timeout', 'memory', 'ci', 'build', 'deploy', 'redis', 'db', 'database'],
  },
  {
    label: 'User Experience & Design',
    color: '#DBEAFE',
    stroke: '#2563EB',
    keywords: ['ui', 'ux', 'design', 'user', 'onboard', 'mobile', 'dark', 'accessible', 'a11y', 'cursor', 'canvas', 'search', 'confusing', 'layout', 'button', 'flow', 'polish'],
  },
  {
    label: 'Security & Permissions',
    color: '#FEE2E2',
    stroke: '#DC2626',
    keywords: ['auth', 'security', 'token', 'password', 'role', 'permission', 'rbac', 'ssl', 'https', 'secret', 'key', 'privacy', 'audit', 'login', 'access', 'viewer', 'owner'],
  },
  {
    label: 'Collaboration & Process',
    color: '#FEF3C7',
    stroke: '#D97706',
    keywords: ['team', 'meeting', 'review', 'retro', 'sprint', 'sync', 'doc', 'docs', 'owner', 'action', 'comment', 'notify', 'mention', 'communication', 'handoff', 'plan', 'roadmap'],
  },
  {
    label: 'AI & Automation',
    color: '#F3E8FF',
    stroke: '#9333EA',
    keywords: ['ai', 'llm', 'prompt', 'cluster', 'summary', 'diagram', 'automate', 'worker', 'job', 'queue', 'model', 'smart', 'suggest'],
  },
];

function fallbackCluster(stickies: BoardObject[]) {
  const buckets = new Map<string, { label: string; color: string; stroke: string; noteIds: string[] }>();

  for (const note of stickies) {
    const lower = note.text.toLowerCase();
    let bestRule = THEME_RULES[THEME_RULES.length - 1];
    let bestScore = 0;

    for (const rule of THEME_RULES) {
      let score = 0;
      for (const kw of rule.keywords) {
        if (lower.includes(kw)) score += 1;
      }
      if (score > bestScore) {
        bestScore = score;
        bestRule = rule;
      }
    }

    if (bestScore === 0) {
      bestRule = {
        label: 'General Ideas & Notes',
        color: '#F1F5F9',
        stroke: '#64748B',
        keywords: [],
      };
    }

    const existing = buckets.get(bestRule.label);
    if (existing) {
      existing.noteIds.push(note.id);
    } else {
      buckets.set(bestRule.label, {
        label: bestRule.label,
        color: bestRule.color,
        stroke: bestRule.stroke,
        noteIds: [note.id],
      });
    }
  }

  const clusters = Array.from(buckets.values());
  return {
    clusters: clusters.map((c) => ({ label: c.label, color: c.color, noteIds: c.noteIds })),
    summary: `Grouped ${stickies.length} sticky note${stickies.length === 1 ? '' : 's'} into ${clusters.length} theme${clusters.length === 1 ? '' : 's'}.`,
  };
}

export async function runClusterStickies(
  allObjects: BoardObject[],
  selectedIds: string[],
  config: AIProviderConfig = {},
): Promise<AIExecutionResult> {
  const selectedSet = new Set(selectedIds);
  const candidates = allObjects.filter(
    (o) => o.type === 'sticky' && (selectedSet.size === 0 || selectedSet.has(o.id)),
  );

  if (candidates.length === 0) {
    throw new Error('No sticky notes found to cluster. Add or select at least one sticky note.');
  }

  let provider = 'deterministic-fallback';
  let parsed = fallbackCluster(candidates);

  const llmRes = await callJsonLLM(
    'You are an expert workshop facilitator. Group the provided sticky notes into 2-5 concise, meaningful themes. Return JSON matching: {"clusters":[{"label":"string","color":"#HEX","noteIds":["id"]}],"summary":"string"}. Every input note id must appear in exactly one cluster.',
    JSON.stringify(candidates.map((n) => ({ id: n.id, text: n.text }))),
    config,
  );

  if (llmRes) {
    const validated = aiClusterOutputSchema.safeParse(llmRes.data);
    if (validated.success) {
      const allowedIds = new Set(candidates.map((c) => c.id));
      const seen = new Set<string>();
      const cleaned = validated.data.clusters
        .map((c) => ({
          ...c,
          noteIds: c.noteIds.filter((id) => {
            if (!allowedIds.has(id) || seen.has(id)) return false;
            seen.add(id);
            return true;
          }),
        }))
        .filter((c) => c.noteIds.length > 0);
      // Ensure no note is dropped
      const missing = candidates.filter((c) => !seen.has(c.id)).map((c) => c.id);
      if (missing.length > 0 && cleaned.length > 0) {
        cleaned[0].noteIds.push(...missing);
      }
      if (cleaned.length > 0) {
        parsed = { clusters: cleaned, summary: validated.data.summary };
        provider = llmRes.provider;
      }
    }
  }

  const bounds = computeBounds(candidates);
  const originX = Number.isFinite(bounds.minX) ? bounds.minX : 100;
  const originY = Number.isFinite(bounds.minY) ? bounds.minY : 100;

  const operations: AIOperation[] = [];
  const noteMap = new Map(candidates.map((c) => [c.id, c]));
  const noteW = 210;
  const noteH = 140;
  const gap = 24;
  const padX = 30;
  const padTop = 64;
  const padBottom = 30;
  const clusterGap = 48;

  let cursorX = originX;
  for (let i = 0; i < parsed.clusters.length; i++) {
    const cluster = parsed.clusters[i];
    const cols = Math.min(2, Math.max(1, Math.ceil(Math.sqrt(cluster.noteIds.length))));
    const rows = Math.ceil(cluster.noteIds.length / cols);
    const frameW = cols * noteW + (cols - 1) * gap + padX * 2;
    const frameH = rows * noteH + (rows - 1) * gap + padTop + padBottom;
    const frameColor = cluster.color.startsWith('#') ? cluster.color : '#F1F5F9';

    operations.push({
      kind: 'create',
      id: uid('ai-cluster-frame'),
      object: {
        id: '',
        type: 'frame',
        x: cursorX,
        y: originY,
        w: frameW,
        h: frameH,
        text: cluster.label,
        fill: frameColor,
        stroke: '#64748B',
        color: '#0F172A',
        zIndex: -80,
      },
    });

    cluster.noteIds.forEach((id, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const orig = noteMap.get(id);
      if (!orig) return;
      operations.push({
        kind: 'patch',
        id,
        patch: {
          x: cursorX + padX + col * (noteW + gap),
          y: originY + padTop + row * (noteH + gap),
          w: noteW,
          h: noteH,
          fill: frameColor,
          stroke: '#475569',
          zIndex: 10 + idx,
        },
      });
    });

    cursorX += frameW + clusterGap;
  }

  return {
    provider,
    summary: parsed.summary,
    operations,
  };
}

function fallbackDiagram(prompt: string): {
  title: string;
  nodes: Array<{ key: string; label: string; shape: 'rect' | 'ellipse' | 'sticky'; layer: number; fill: string }>;
  edges: Array<{ from: string; to: string; label: string }>;
  summary: string;
} {
  const lower = prompt.toLowerCase();

  if (lower.includes('url') && (lower.includes('short') || lower.includes('tiny') || lower.includes('bitly'))) {
    return {
      title: 'URL Shortener Architecture',
      nodes: [
        { key: 'client', label: 'Client\n(Browser / Mobile)', shape: 'rect' as const, layer: 0, fill: '#EEF2FF' },
        { key: 'lb', label: 'Load Balancer\n(TLS + Rate Limit)', shape: 'rect' as const, layer: 1, fill: '#E0F2FE' },
        { key: 'write', label: 'Write Service\n(POST /shorten)', shape: 'rect' as const, layer: 2, fill: '#ECFDF5' },
        { key: 'read', label: 'Redirect Service\n(GET /:code -> 302)', shape: 'rect' as const, layer: 2, fill: '#FEF3C7' },
        { key: 'kgs', label: 'Key Generator\n(Base62 IDs)', shape: 'rect' as const, layer: 3, fill: '#F3E8FF' },
        { key: 'cache', label: 'Redis Cache\n(Hot Short URLs)', shape: 'ellipse' as const, layer: 3, fill: '#FEE2E2' },
        { key: 'db', label: 'Database\n(URL Mappings)', shape: 'ellipse' as const, layer: 3, fill: '#DBEAFE' },
        { key: 'analytics', label: 'Analytics Queue\n(Click Events)', shape: 'rect' as const, layer: 4, fill: '#FCE7F3' },
      ],
      edges: [
        { from: 'client', to: 'lb', label: 'HTTPS' },
        { from: 'lb', to: 'write', label: 'Create' },
        { from: 'lb', to: 'read', label: 'Redirect' },
        { from: 'write', to: 'kgs', label: 'Allocate ID' },
        { from: 'write', to: 'db', label: 'Store' },
        { from: 'read', to: 'cache', label: 'Lookup' },
        { from: 'cache', to: 'db', label: 'Cache Miss' },
        { from: 'read', to: 'analytics', label: 'Emit Click' },
      ],
      summary: 'Generated URL shortener architecture with 8 components and 8 data flows.',
    };
  }

  if (lower.includes('chat') || lower.includes('messag') || lower.includes('slack') || lower.includes('realtime')) {
    return {
      title: 'Realtime Chat Architecture',
      nodes: [
        { key: 'clients', label: 'Web / Mobile Clients', shape: 'rect' as const, layer: 0, fill: '#EEF2FF' },
        { key: 'gateway', label: 'WebSocket Gateway', shape: 'rect' as const, layer: 1, fill: '#E0F2FE' },
        { key: 'auth', label: 'Auth Service\n(JWT Verification)', shape: 'rect' as const, layer: 1, fill: '#FEE2E2' },
        { key: 'chat', label: 'Chat Service\n(Rooms & Delivery)', shape: 'rect' as const, layer: 2, fill: '#ECFDF5' },
        { key: 'presence', label: 'Presence Service', shape: 'rect' as const, layer: 2, fill: '#FEF3C7' },
        { key: 'pubsub', label: 'Redis Pub/Sub', shape: 'ellipse' as const, layer: 3, fill: '#F3E8FF' },
        { key: 'db', label: 'Message Store\n(PostgreSQL)', shape: 'ellipse' as const, layer: 3, fill: '#DBEAFE' },
      ],
      edges: [
        { from: 'clients', to: 'gateway', label: 'WSS' },
        { from: 'gateway', to: 'auth', label: 'Verify' },
        { from: 'gateway', to: 'chat', label: 'Send Msg' },
        { from: 'gateway', to: 'presence', label: 'Heartbeat' },
        { from: 'chat', to: 'pubsub', label: 'Fan-out' },
        { from: 'chat', to: 'db', label: 'Persist' },
      ],
      summary: 'Generated realtime chat architecture with gateway, pub/sub fan-out, and persistence.',
    };
  }

  if (lower.includes('e-commerce') || lower.includes('ecommerce') || lower.includes('shop') || lower.includes('checkout') || lower.includes('order')) {
    return {
      title: 'E-Commerce Platform Architecture',
      nodes: [
        { key: 'web', label: 'Storefront Web App', shape: 'rect' as const, layer: 0, fill: '#EEF2FF' },
        { key: 'gw', label: 'API Gateway', shape: 'rect' as const, layer: 1, fill: '#E0F2FE' },
        { key: 'catalog', label: 'Catalog & Search', shape: 'rect' as const, layer: 2, fill: '#ECFDF5' },
        { key: 'cart', label: 'Cart & Checkout', shape: 'rect' as const, layer: 2, fill: '#FEF3C7' },
        { key: 'pay', label: 'Payment Provider', shape: 'rect' as const, layer: 3, fill: '#FCE7F3' },
        { key: 'orders', label: 'Orders DB\n(PostgreSQL)', shape: 'ellipse' as const, layer: 3, fill: '#DBEAFE' },
        { key: 'notify', label: 'Notification Worker', shape: 'rect' as const, layer: 3, fill: '#F3E8FF' },
      ],
      edges: [
        { from: 'web', to: 'gw', label: 'HTTPS' },
        { from: 'gw', to: 'catalog', label: 'Browse' },
        { from: 'gw', to: 'cart', label: 'Purchase' },
        { from: 'cart', to: 'pay', label: 'Charge' },
        { from: 'cart', to: 'orders', label: 'Save Order' },
        { from: 'cart', to: 'notify', label: 'Email Receipt' },
      ],
      summary: 'Generated e-commerce checkout and catalog architecture.',
    };
  }

  // Generic intelligent diagram derived from prompt keywords
  const cleanTitle = prompt.trim().slice(0, 64) || 'System Architecture';
  return {
    title: cleanTitle,
    nodes: [
      { key: 'user', label: 'Users / Clients', shape: 'rect' as const, layer: 0, fill: '#EEF2FF' },
      { key: 'edge', label: 'API Gateway\n(Auth + Routing)', shape: 'rect' as const, layer: 1, fill: '#E0F2FE' },
      { key: 'svc', label: 'Core Application\nService', shape: 'rect' as const, layer: 2, fill: '#ECFDF5' },
      { key: 'worker', label: 'Background Worker\n(Async Tasks)', shape: 'rect' as const, layer: 2, fill: '#F3E8FF' },
      { key: 'cache', label: 'Redis\nCache & Queue', shape: 'ellipse' as const, layer: 3, fill: '#FEE2E2' },
      { key: 'db', label: 'PostgreSQL\nPrimary Store', shape: 'ellipse' as const, layer: 3, fill: '#DBEAFE' },
    ],
    edges: [
      { from: 'user', to: 'edge', label: 'HTTPS' },
      { from: 'edge', to: 'svc', label: 'Requests' },
      { from: 'svc', to: 'db', label: 'Read/Write' },
      { from: 'svc', to: 'cache', label: 'Cache / Enqueue' },
      { from: 'cache', to: 'worker', label: 'Jobs' },
      { from: 'worker', to: 'db', label: 'Persist Results' },
    ],
    summary: `Generated diagram for "${cleanTitle}" with 6 components and 6 connectors.`,
  };
}

export async function runTextToDiagram(
  prompt: string,
  allObjects: BoardObject[],
  config: AIProviderConfig = {},
): Promise<AIExecutionResult> {
  const cleanPrompt = prompt.trim();
  if (!cleanPrompt) {
    throw new Error('Please enter a prompt describing the diagram to generate.');
  }

  let provider = 'deterministic-fallback';
  let parsed = fallbackDiagram(cleanPrompt);

  const llmRes = await callJsonLLM(
    'You are a software architect drawing clear, clean layered architecture diagrams on a whiteboard. Return ONLY valid JSON matching: {"title":"string","nodes":[{"key":"string","label":"string","shape":"rect|ellipse|sticky","layer":0-5,"fill":"#HEX"}],"edges":[{"from":"nodeKey","to":"nodeKey","label":"string"}],"summary":"string"}. Use 5-10 nodes organized left-to-right across layers 0..3 or 0..4.',
    cleanPrompt,
    config,
  );

  if (llmRes) {
    const validated = aiDiagramOutputSchema.safeParse(llmRes.data);
    if (validated.success) {
      parsed = {
        ...validated.data,
        nodes: validated.data.nodes.map((n) => ({
          ...n,
          fill: n.fill ?? '#EEF2FF',
        })),
      };
      provider = llmRes.provider;
    }
  }

  // Place diagram to the right of existing board content so nothing overlaps
  const hasExisting = allObjects.length > 0;
  const bounds = computeBounds(allObjects);
  const startX = hasExisting ? bounds.maxX + 120 : 80;
  const startY = hasExisting ? bounds.minY : 80;

  // Group nodes by layer for neat left-to-right layout
  const layers = new Map<number, typeof parsed.nodes>();
  for (const n of parsed.nodes) {
    const list = layers.get(n.layer) ?? [];
    list.push(n);
    layers.set(n.layer, list);
  }
  const sortedLayers = Array.from(layers.keys()).sort((a, b) => a - b);

  const nodeW = 200;
  const nodeH = 88;
  const colGap = 110;
  const rowGap = 48;
  const padX = 50;
  const padTop = 76;
  const padBottom = 50;

  const maxRows = Math.max(...Array.from(layers.values()).map((l) => l.length), 1);
  const totalW = sortedLayers.length * nodeW + Math.max(0, sortedLayers.length - 1) * colGap + padX * 2;
  const totalH = maxRows * nodeH + Math.max(0, maxRows - 1) * rowGap + padTop + padBottom;

  const operations: AIOperation[] = [
    {
      kind: 'create',
      id: uid('ai-diag-frame'),
      object: {
        id: '',
        type: 'frame',
        x: startX,
        y: startY,
        w: totalW,
        h: totalH,
        text: parsed.title,
        fill: '#F8FAFC',
        stroke: '#6366F1',
        color: '#1E1B4B',
        zIndex: -90,
      },
    },
  ];

  const keyToId = new Map<string, string>();
  const innerH = totalH - padTop - padBottom;

  sortedLayers.forEach((layerKey, colIdx) => {
    const colNodes = layers.get(layerKey) ?? [];
    const colContentH = colNodes.length * nodeH + Math.max(0, colNodes.length - 1) * rowGap;
    const colStartY = startY + padTop + (innerH - colContentH) / 2;

    colNodes.forEach((node, rowIdx) => {
      const id = uid('ai-node');
      keyToId.set(node.key, id);
      operations.push({
        kind: 'create',
        id,
        object: {
          id,
          type: node.shape,
          x: startX + padX + colIdx * (nodeW + colGap),
          y: colStartY + rowIdx * (nodeH + rowGap),
          w: nodeW,
          h: nodeH,
          text: node.label,
          fill: node.fill || '#EEF2FF',
          stroke: node.shape === 'ellipse' ? '#2563EB' : '#4F46E5',
          color: '#0F172A',
          fontSize: 14,
          zIndex: 10,
        },
      });
    });
  });

  for (const edge of parsed.edges) {
    const fromId = keyToId.get(edge.from);
    const toId = keyToId.get(edge.to);
    if (!fromId || !toId) continue;
    const id = uid('ai-edge');
    operations.push({
      kind: 'create',
      id,
      object: {
        id,
        type: 'connector',
        x: 0,
        y: 0,
        w: 0,
        h: 0,
        text: edge.label ?? '',
        fromId,
        toId,
        stroke: '#475569',
        strokeWidth: 2,
        fontSize: 12,
        zIndex: 5,
      },
    });
  }

  return {
    provider,
    summary: parsed.summary || `Created "${parsed.title}" diagram.`,
    operations,
  };
}

function fallbackSummary(objects: BoardObject[]) {
  const nonEmpty = objects.filter((o) => o.type !== 'connector' && o.text.trim().length > 0);
  const frames = nonEmpty.filter((o) => o.type === 'frame').map((f) => f.text.trim());
  const notes = nonEmpty.filter((o) => o.type !== 'frame');

  const decisions: string[] = [];
  const actionItems: string[] = [];
  const general: string[] = [];

  for (const n of notes) {
    const t = n.text.trim();
    const l = t.toLowerCase();
    if (l.includes('action') || l.includes('owner:') || l.includes('todo') || l.includes('will ') || l.includes('@') || l.includes('fix ') || l.includes('add ')) {
      actionItems.push(t.slice(0, 140));
    } else if (l.includes('decid') || l.includes('agree') || l.includes('ship') || l.includes('adopt') || l.includes('use ')) {
      decisions.push(t.slice(0, 140));
    } else {
      general.push(t.slice(0, 140));
    }
  }

  if (decisions.length === 0) {
    decisions.push(
      general[0]
        ? `Prioritize alignment on: "${general[0]}"`
        : 'Continue iterating with shared CRDT state and automated checks.',
    );
  }
  if (actionItems.length === 0) {
    actionItems.push('Assign owners to the top 3 stickies before the next checkpoint.');
    actionItems.push('Review open comments and resolve blockers.');
  }

  const themes =
    frames.length > 0
      ? frames.slice(0, 5)
      : general.slice(0, 4).map((g) => (g.length > 50 ? `${g.slice(0, 47)}...` : g));

  return {
    title: 'AI Board Summary',
    overview: `Synthesized ${objects.length} board objects (${notes.length} labeled items across ${frames.length || 1} section${frames.length === 1 ? '' : 's'}).`,
    themes: themes.length > 0 ? themes : ['General brainstorming & planning'],
    decisions: decisions.slice(0, 5),
    actionItems: actionItems.slice(0, 6),
  };
}

export async function runBoardSummary(
  objects: BoardObject[],
  config: AIProviderConfig = {},
): Promise<AIExecutionResult> {
  let provider = 'deterministic-fallback';
  let parsed = fallbackSummary(objects);

  const sample = objects
    .filter((o) => o.text.trim().length > 0)
    .slice(0, 120)
    .map((o) => ({ type: o.type, text: o.text.slice(0, 300) }));

  if (sample.length > 0) {
    const llmRes = await callJsonLLM(
      'You are an executive meeting facilitator summarizing a collaborative whiteboard. Return ONLY valid JSON matching: {"title":"string","overview":"string","themes":["string"],"decisions":["string"],"actionItems":["string"]}.',
      JSON.stringify(sample),
      config,
    );
    if (llmRes) {
      const validated = aiSummaryOutputSchema.safeParse(llmRes.data);
      if (validated.success) {
        parsed = validated.data;
        provider = llmRes.provider;
      }
    }
  }

  const bounds = computeBounds(objects);
  const startX = objects.length > 0 ? bounds.maxX + 100 : 100;
  const startY = objects.length > 0 ? bounds.minY : 100;

  const operations: AIOperation[] = [
    {
      kind: 'create',
      id: uid('ai-sum-frame'),
      object: {
        id: '',
        type: 'frame',
        x: startX,
        y: startY,
        w: 760,
        h: 540,
        text: parsed.title,
        fill: '#F5F3FF',
        stroke: '#7C3AED',
        color: '#4C1D95',
        zIndex: -80,
      },
    },
    {
      kind: 'create',
      id: uid('ai-sum-overview'),
      object: {
        id: '',
        type: 'rect',
        x: startX + 30,
        y: startY + 60,
        w: 700,
        h: 92,
        text: `Overview\n${parsed.overview}`,
        fill: '#FFFFFF',
        stroke: '#8B5CF6',
        color: '#1E293B',
        fontSize: 14,
        zIndex: 10,
      },
    },
    {
      kind: 'create',
      id: uid('ai-sum-decisions'),
      object: {
        id: '',
        type: 'sticky',
        x: startX + 30,
        y: startY + 180,
        w: 335,
        h: 170,
        text: `Key Decisions\n• ${parsed.decisions.join('\n• ')}`,
        fill: '#DCFCE7',
        stroke: '#16A34A',
        color: '#14532D',
        fontSize: 13,
        zIndex: 10,
      },
    },
    {
      kind: 'create',
      id: uid('ai-sum-actions'),
      object: {
        id: '',
        type: 'sticky',
        x: startX + 395,
        y: startY + 180,
        w: 335,
        h: 170,
        text: `Action Items\n☐ ${parsed.actionItems.join('\n☐ ')}`,
        fill: '#FEF3C7',
        stroke: '#D97706',
        color: '#78350F',
        fontSize: 13,
        zIndex: 10,
      },
    },
    {
      kind: 'create',
      id: uid('ai-sum-themes'),
      object: {
        id: '',
        type: 'rect',
        x: startX + 30,
        y: startY + 378,
        w: 700,
        h: 120,
        text: `Key Themes\n• ${parsed.themes.join('\n• ')}`,
        fill: '#EEF2FF',
        stroke: '#6366F1',
        color: '#1E1B4B',
        fontSize: 13,
        zIndex: 10,
      },
    },
  ];

  return {
    provider,
    summary: `Placed board summary with ${parsed.decisions.length} decisions and ${parsed.actionItems.length} action items.`,
    operations,
  };
}

export async function runBoardCritique(
  objects: BoardObject[],
  config: AIProviderConfig = {},
): Promise<AIExecutionResult> {
  const candidates = objects.filter((o) => o.type !== 'connector').slice(0, 40);
  let provider = 'deterministic-fallback';
  let comments: AICritiqueComment[] = [];

  const llmRes = await callJsonLLM(
    'You are a pragmatic design & architecture reviewer critiquing a collaborative board. Return JSON: {"comments":[{"objectId":"id or null","body":"constructive critique"}],"summary":"string"}. Provide 2-5 specific critiques referencing real object ids.',
    JSON.stringify(candidates.map((o) => ({ id: o.id, type: o.type, text: o.text.slice(0, 200) }))),
    config,
  );

  if (llmRes) {
    const validated = aiCritiqueOutputSchema.safeParse(llmRes.data);
    if (validated.success) {
      const validIds = new Set(candidates.map((c) => c.id));
      comments = validated.data.comments.map((c) => ({
        objectId: c.objectId && validIds.has(c.objectId) ? c.objectId : null,
        body: c.body,
      }));
      provider = llmRes.provider;
    }
  }

  if (comments.length === 0) {
    const unlabeled = candidates.find((o) => o.text.trim().length === 0);
    if (unlabeled) {
      comments.push({
        objectId: unlabeled.id,
        body: `AI Critique: This ${unlabeled.type} is missing a label — adding a clear title helps collaborators scan the board quickly.`,
      });
    }
    const longNote = candidates.find((o) => o.type === 'sticky' && o.text.length > 90);
    if (longNote) {
      comments.push({
        objectId: longNote.id,
        body: 'AI Critique: Consider splitting this dense sticky note into 2–3 atomic ideas so it clusters and prioritizes more cleanly.',
      });
    }
    const target = candidates[0] ?? null;
    comments.push({
      objectId: target ? target.id : null,
      body: 'AI Critique: Clarify the owner, success metric, or target milestone for this section to make next steps actionable.',
    });
    const connectorCount = objects.filter((o) => o.type === 'connector').length;
    if (candidates.length >= 3 && connectorCount === 0) {
      comments.push({
        objectId: null,
        body: 'AI Critique: There are multiple items without connectors — linking dependencies or flows will make relationships explicit.',
      });
    }
  }

  return {
    provider,
    summary: `Added ${comments.length} AI critique comment${comments.length === 1 ? '' : 's'} to the board.`,
    operations: [],
    critiqueComments: comments,
  };
}
