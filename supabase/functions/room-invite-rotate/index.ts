import { runRoomJsonFunction } from '../_shared/room_entry.ts';
import { handleRoomInviteRotate } from '../_shared/room_handlers.ts';

Deno.serve((request) =>
  runRoomJsonFunction(request, handleRoomInviteRotate, Deno.env.toObject()),
);
