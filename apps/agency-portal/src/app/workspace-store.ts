import { createSignal } from './signal.js';

/**
 * The workspace chosen in the header (null: every workspace the caller can
 * see). The API client sends it as X-Workspace-Id to workspace-scoped
 * operations that do not name another; screens that work across workspaces
 * name each workspace themselves.
 */
export const workspaceStore = createSignal<string | null>(null);
