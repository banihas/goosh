// Revoke an active cloud sync invite email (admin only; admin seed protected).
import { runSyncInviteJsonFunction } from '../_shared/sync_invite_entry.ts';
import { handleSyncInviteRevoke } from '../_shared/sync_invite_handlers.ts';

Deno.serve((request) =>
  runSyncInviteJsonFunction(
    request,
    handleSyncInviteRevoke,
    Deno.env.toObject(),
  ),
);
