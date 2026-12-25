import { runRoomJsonFunction } from '../_shared/room_entry.ts';
import { handleRoomCreate } from '../_shared/room_handlers.ts';

Deno.serve((request) =>
  runRoomJsonFunction(request, handleRoomCreate, Deno.env.toObject()),
);
