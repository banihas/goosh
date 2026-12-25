// Member list for a shared workspace the caller belongs to (safe fields only).
import { runWorkspaceJsonFunction } from '../_shared/workspace_entry.ts';
import { handleWorkspaceMembersList } from '../_shared/workspace_handlers.ts';

Deno.serve((request) =>
  runWorkspaceJsonFunction(
    request,
    handleWorkspaceMembersList,
    Deno.env.toObject(),
  ),
);
