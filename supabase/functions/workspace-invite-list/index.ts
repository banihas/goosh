// List safe metadata for a shared workspace's pending invitations (owner only).
import { runWorkspaceJsonFunction } from '../_shared/workspace_entry.ts';
import { handleWorkspaceInviteList } from '../_shared/workspace_handlers.ts';

Deno.serve((request) =>
  runWorkspaceJsonFunction(
    request,
    handleWorkspaceInviteList,
    Deno.env.toObject(),
  ),
);
