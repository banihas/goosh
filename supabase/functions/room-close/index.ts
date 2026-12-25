import { runRoomJsonFunction } from '../_shared/room_entry.ts';
import { handleRoomClose } from '../_shared/room_handlers.ts';

Deno.serve((request) =>
  runRoomJsonFunction(request, handleRoomClose, Deno.env.toObject()),
);
