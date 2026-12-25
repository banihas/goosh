// Remove a member (owner) or leave a shared workspace (self); last-owner guard.
import { runWorkspaceJsonFunction } from '../_shared/workspace_entry.ts';
import { handleWorkspaceMemberRemove } from '../_shared/workspace_handlers.ts';

Deno.serve((request) =>
  runWorkspaceJsonFunction(
    request,
    handleWorkspaceMemberRemove,
    Deno.env.toObject(),
  ),
);
