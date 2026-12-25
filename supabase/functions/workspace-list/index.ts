// List the caller's personal workspace plus shared workspaces they belong to.
import { runWorkspaceJsonFunction } from '../_shared/workspace_entry.ts';
import { handleWorkspaceList } from '../_shared/workspace_handlers.ts';

Deno.serve((request) =>
  runWorkspaceJsonFunction(request, handleWorkspaceList, Deno.env.toObject()),
);
