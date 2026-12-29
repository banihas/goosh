// Add a normalized email to the invite-only cloud sync allowlist (admin only).
import { runSyncInviteJsonFunction } from '../_shared/sync_invite_entry.ts';
import { handleSyncInviteAdd } from '../_shared/sync_invite_handlers.ts';

Deno.serve((request) =>
  runSyncInviteJsonFunction(
    request,
    handleSyncInviteAdd,
    Deno.env.toObject(),
  ),
);
