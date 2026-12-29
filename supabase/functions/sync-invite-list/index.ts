// List the cloud-sync admin emails and active invite allowlist (admin only).
import { runSyncInviteJsonFunction } from '../_shared/sync_invite_entry.ts';
import { handleSyncInviteList } from '../_shared/sync_invite_handlers.ts';

Deno.serve((request) =>
  runSyncInviteJsonFunction(
    request,
    handleSyncInviteList,
    Deno.env.toObject(),
  ),
);
