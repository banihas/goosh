import { runRoomJsonFunction } from '../_shared/room_entry.ts';
import { handleRoomJoin } from '../_shared/room_handlers.ts';

Deno.serve((request) =>
  runRoomJsonFunction(request, handleRoomJoin, Deno.env.toObject()),
);
