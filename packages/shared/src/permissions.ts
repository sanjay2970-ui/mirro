import type { Role } from './types.js';

export const ROLE_RANK: Record<Role, number> = {
  viewer: 1,
  commenter: 2,
  editor: 3,
  owner: 4,
};

export function hasAtLeastRole(role: Role | null | undefined, required: Role): boolean {
  if (!role) return false;
  return ROLE_RANK[role] >= ROLE_RANK[required];
}

export function canRead(role: Role | null | undefined): boolean {
  return hasAtLeastRole(role, 'viewer');
}

export function canComment(role: Role | null | undefined): boolean {
  return hasAtLeastRole(role, 'commenter');
}

export function canEdit(role: Role | null | undefined): boolean {
  return hasAtLeastRole(role, 'editor');
}

export function canManage(role: Role | null | undefined): boolean {
  return hasAtLeastRole(role, 'owner');
}

export function isValidRole(value: unknown): value is Role {
  return value === 'owner' || value === 'editor' || value === 'commenter' || value === 'viewer';
}
