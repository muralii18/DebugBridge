-- Phase 6.4: Persistent Debugging Room Lifecycle & Session History Events

CREATE TABLE debugging_room_events (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id    UUID NOT NULL REFERENCES debugging_rooms(id) ON DELETE CASCADE,
  actor_id   UUID REFERENCES users(id) ON DELETE SET NULL,
  event_type VARCHAR(32) NOT NULL
             CHECK (event_type IN (
               'room_created',
               'participant_joined',
               'participant_left',
               'room_closed',
               'session_ended'
             )),
  metadata   JSONB NOT NULL DEFAULT '{}'::jsonb
             CHECK (jsonb_typeof(metadata) = 'object'),
  dedup_key  VARCHAR(120)
             CHECK (
               dedup_key IS NULL
               OR (CHAR_LENGTH(BTRIM(dedup_key)) >= 1 AND CHAR_LENGTH(dedup_key) <= 120)
             ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_debugging_room_events_timeline
  ON debugging_room_events (room_id, created_at ASC, id ASC);

CREATE INDEX idx_debugging_room_events_actor
  ON debugging_room_events (actor_id)
  WHERE actor_id IS NOT NULL;

CREATE UNIQUE INDEX uq_debugging_room_events_singleton
  ON debugging_room_events (room_id, event_type)
  WHERE event_type IN ('room_created', 'room_closed', 'session_ended');

CREATE UNIQUE INDEX uq_debugging_room_events_dedup_key
  ON debugging_room_events (room_id, dedup_key)
  WHERE dedup_key IS NOT NULL;
