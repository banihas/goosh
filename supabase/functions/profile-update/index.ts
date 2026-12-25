// Update the caller's own display name (used for friendly member lists).
import { runWorkspaceJsonFunction } from '../_shared/workspace_entry.ts';
import { handleProfileUpdate } from '../_shared/workspace_handlers.ts';

Deno.serve((request) =>
  runWorkspaceJsonFunction(request, handleProfileUpdate, Deno.env.toObject()),
);
