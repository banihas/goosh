// Revoke a pending invitation link (owner only; idempotent).
import { runWorkspaceJsonFunction } from '../_shared/workspace_entry.ts';
import { handleWorkspaceInviteRevoke } from '../_shared/workspace_handlers.ts';

Deno.serve((request) =>
  runWorkspaceJsonFunction(
    request,
    handleWorkspaceInviteRevoke,
    Deno.env.toObject(),
  ),
);
