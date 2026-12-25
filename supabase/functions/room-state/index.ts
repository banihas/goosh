import { runRoomJsonFunction } from '../_shared/room_entry.ts';
import { handleRoomState } from '../_shared/room_handlers.ts';

Deno.serve((request) =>
  runRoomJsonFunction(request, handleRoomState, Deno.env.toObject()),
);
