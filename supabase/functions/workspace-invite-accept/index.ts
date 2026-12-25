// Accept an invitation link as the signed-in account (free tier allowed; no
// host entitlement required). Raw token is hashed in memory and never echoed.
import { runWorkspaceJsonFunction } from '../_shared/workspace_entry.ts';
import { handleWorkspaceInviteAccept } from '../_shared/workspace_handlers.ts';

Deno.serve((request) =>
  runWorkspaceJsonFunction(
    request,
    handleWorkspaceInviteAccept,
    Deno.env.toObject(),
  ),
);
