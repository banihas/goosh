import { runRoomJsonFunction } from '../_shared/room_entry.ts';
import { handleRoomInviteRevoke } from '../_shared/room_handlers.ts';

Deno.serve((request) =>
  runRoomJsonFunction(request, handleRoomInviteRevoke, Deno.env.toObject()),
);
