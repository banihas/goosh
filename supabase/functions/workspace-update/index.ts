// Rename a shared workspace (owner only; personal workspaces unchanged).
import { runWorkspaceJsonFunction } from '../_shared/workspace_entry.ts';
import { handleWorkspaceUpdate } from '../_shared/workspace_handlers.ts';

Deno.serve((request) =>
  runWorkspaceJsonFunction(request, handleWorkspaceUpdate, Deno.env.toObject()),
);
