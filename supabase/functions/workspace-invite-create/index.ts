// Create an expiring, owner-revocable, single-use invite link (raw token is
// returned once; only its SHA-256 hash is stored).
import { runWorkspaceJsonFunction } from '../_shared/workspace_entry.ts';
import { handleWorkspaceInviteCreate } from '../_shared/workspace_handlers.ts';

Deno.serve((request) =>
  runWorkspaceJsonFunction(
    request,
    handleWorkspaceInviteCreate,
    Deno.env.toObject(),
  ),
);
