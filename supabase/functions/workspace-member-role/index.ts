// Change a member's role in a shared workspace (owner only; last-owner guard).
import { runWorkspaceJsonFunction } from '../_shared/workspace_entry.ts';
import { handleWorkspaceMemberRole } from '../_shared/workspace_handlers.ts';

Deno.serve((request) =>
  runWorkspaceJsonFunction(
    request,
    handleWorkspaceMemberRole,
    Deno.env.toObject(),
  ),
);
