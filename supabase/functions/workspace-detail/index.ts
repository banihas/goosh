// Shared workspace detail for members: metadata, role, member list (no
// emails), and owner-only pending invitation metadata (never token hashes).
import { runWorkspaceJsonFunction } from '../_shared/workspace_entry.ts';
import { handleWorkspaceDetail } from '../_shared/workspace_handlers.ts';

Deno.serve((request) =>
  runWorkspaceJsonFunction(request, handleWorkspaceDetail, Deno.env.toObject()),
);
