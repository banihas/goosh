import { runRoomJsonFunction } from '../_shared/room_entry.ts';
import { handleRoomCommentCreate } from '../_shared/room_handlers.ts';

Deno.serve((request) =>
  runRoomJsonFunction(request, handleRoomCommentCreate, Deno.env.toObject()),
);
