import { runRoomJsonFunction } from '../_shared/room_entry.ts';
import { handleRoomGuestRemove } from '../_shared/room_handlers.ts';

Deno.serve((request) =>
  runRoomJsonFunction(request, handleRoomGuestRemove, Deno.env.toObject()),
);
