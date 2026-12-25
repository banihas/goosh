// Create a shared workspace (hosted: requires active Sync/Ask entitlement;
// self-host: any authenticated user). Thin wrapper around the shared handler.
import { runWorkspaceJsonFunction } from '../_shared/workspace_entry.ts';
import { handleWorkspaceCreate } from '../_shared/workspace_handlers.ts';

Deno.serve((request) =>
  runWorkspaceJsonFunction(request, handleWorkspaceCreate, Deno.env.toObject()),
);
