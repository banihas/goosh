import { runRoomJsonFunction } from '../_shared/room_entry.ts';
import { handleRoomHighlightDelete } from '../_shared/room_handlers.ts';

Deno.serve((request) =>
  runRoomJsonFunction(request, handleRoomHighlightDelete, Deno.env.toObject()),
);
