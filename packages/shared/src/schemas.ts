import { z } from 'zod';

export const objectTypeSchema = z.enum(['sticky', 'rect', 'ellipse', 'text', 'connector', 'frame']);
export const roleSchema = z.enum(['owner', 'editor', 'commenter', 'viewer']);
export const sharePermissionSchema = z.enum(['editor', 'commenter', 'viewer']);
export const templateIdSchema = z.enum(['blank', 'retrospective', 'user_journey', 'system_design']);

export const registerSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(8).max(128),
  name: z.string().trim().min(1).max(100),
});

export const loginSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1).max(128),
});

export const createWorkspaceSchema = z.object({
  name: z.string().trim().min(1).max(100),
});

export const createBoardSchema = z.object({
  workspaceId: z.string().min(1),
  title: z.string().trim().min(1).max(140),
  description: z.string().max(500).optional().default(''),
  template: templateIdSchema.optional().default('blank'),
});

export const updateBoardSchema = z.object({
  title: z.string().trim().min(1).max(140).optional(),
  description: z.string().max(500).optional(),
});

export const createObjectSchema = z.object({
  id: z.string().min(1).max(128).optional(),
  type: objectTypeSchema,
  x: z.number().finite().default(0),
  y: z.number().finite().default(0),
  w: z.number().finite().nonnegative().default(200),
  h: z.number().finite().nonnegative().default(150),
  text: z.string().max(10000).optional().default(''),
  color: z.string().max(64).optional(),
  fill: z.string().max(64).optional(),
  stroke: z.string().max(64).optional(),
  strokeWidth: z.number().finite().min(0).max(20).optional(),
  fontSize: z.number().finite().min(8).max(144).optional(),
  zIndex: z.number().finite().optional(),
  fromId: z.string().max(128).optional(),
  toId: z.string().max(128).optional(),
  fromX: z.number().finite().optional(),
  fromY: z.number().finite().optional(),
  toX: z.number().finite().optional(),
  toY: z.number().finite().optional(),
  locked: z.boolean().optional(),
  rotation: z.number().finite().optional(),
  meta: z.record(z.unknown()).optional(),
});

export const patchObjectSchema = createObjectSchema.partial().omit({ id: true });

export const addMemberSchema = z.object({
  email: z.string().email(),
  role: roleSchema,
});

export const createShareLinkSchema = z.object({
  permission: sharePermissionSchema,
  label: z.string().trim().max(100).optional().default('Shared link'),
  expiresInHours: z.number().int().positive().max(24 * 365).nullable().optional(),
});

export const createCommentSchema = z.object({
  objectId: z.string().min(1).max(128).nullable().optional(),
  body: z.string().trim().min(1).max(4000),
});

export const createReplySchema = z.object({
  body: z.string().trim().min(1).max(4000),
});

export const createVersionSchema = z.object({
  label: z.string().trim().min(1).max(120).optional().default('Manual checkpoint'),
});

export const aiJobRequestSchema = z.object({
  type: z.enum(['cluster', 'diagram', 'summary', 'critique']),
  prompt: z.string().max(2000).optional().default(''),
  selectedObjectIds: z.array(z.string().min(1).max(128)).max(500).optional().default([]),
});

// Structured AI response validation schemas
export const aiClusterOutputSchema = z.object({
  clusters: z
    .array(
      z.object({
        label: z.string().min(1).max(80),
        color: z.string().min(3).max(32),
        noteIds: z.array(z.string().min(1)),
      }),
    )
    .min(1),
  summary: z.string().max(500),
});

export const aiDiagramOutputSchema = z.object({
  title: z.string().min(1).max(120),
  nodes: z
    .array(
      z.object({
        key: z.string().min(1).max(64),
        label: z.string().min(1).max(160),
        shape: z.enum(['rect', 'ellipse', 'sticky']).default('rect'),
        layer: z.number().int().min(0).max(8).default(0),
        fill: z.string().optional(),
      }),
    )
    .min(2)
    .max(24),
  edges: z
    .array(
      z.object({
        from: z.string().min(1),
        to: z.string().min(1),
        label: z.string().max(64).optional().default(''),
      }),
    )
    .max(48),
  summary: z.string().max(500).optional().default('Generated diagram'),
});

export const aiSummaryOutputSchema = z.object({
  title: z.string().min(1).max(120),
  overview: z.string().min(1).max(1000),
  themes: z.array(z.string().min(1).max(200)).max(8),
  decisions: z.array(z.string().min(1).max(300)).max(10),
  actionItems: z.array(z.string().min(1).max(300)).max(12),
});

export const aiCritiqueOutputSchema = z.object({
  comments: z
    .array(
      z.object({
        objectId: z.string().nullable(),
        body: z.string().min(5).max(800),
      }),
    )
    .min(1)
    .max(12),
  summary: z.string().max(500).optional().default('Critique added'),
});
