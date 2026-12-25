import { runRoomJsonFunction } from '../_shared/room_entry.ts';
import { handleRoomCommentDelete } from '../_shared/room_handlers.ts';

Deno.serve((request) =>
  runRoomJsonFunction(request, handleRoomCommentDelete, Deno.env.toObject()),
);
