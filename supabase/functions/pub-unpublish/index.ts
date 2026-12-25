// Goosh hosted web publishing edge function: thin JSON wrapper around the
// shared, injectable handler (auth, entitlement, membership, validation and
// Storage/RPC errors are enforced there).
import { runPublishJsonFunction } from '../_shared/publish_entry.ts';
import { handlePubUnpublish } from '../_shared/publish_handlers.ts';

Deno.serve((request) =>
  runPublishJsonFunction(request, handlePubUnpublish, Deno.env.toObject()),
);
