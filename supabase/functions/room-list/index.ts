import { runRoomJsonFunction } from '../_shared/room_entry.ts';
import { handleRoomList } from '../_shared/room_handlers.ts';

Deno.serve((request) =>
  runRoomJsonFunction(request, handleRoomList, Deno.env.toObject()),
);
