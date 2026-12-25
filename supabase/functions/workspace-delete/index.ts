// Delete a shared workspace (owner only; rejects personal workspaces and
// workspaces that still have publications).
import { runWorkspaceJsonFunction } from '../_shared/workspace_entry.ts';
import { handleWorkspaceDelete } from '../_shared/workspace_handlers.ts';

Deno.serve((request) =>
  runWorkspaceJsonFunction(request, handleWorkspaceDelete, Deno.env.toObject()),
);
