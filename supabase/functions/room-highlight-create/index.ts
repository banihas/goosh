import { runRoomJsonFunction } from '../_shared/room_entry.ts';
import { handleRoomHighlightCreate } from '../_shared/room_handlers.ts';

Deno.serve((request) =>
  runRoomJsonFunction(request, handleRoomHighlightCreate, Deno.env.toObject()),
);
