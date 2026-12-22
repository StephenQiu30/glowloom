-- Transient routing only. A database restart can invalidate every connection
-- without affecting the durable document, its receipts or its history.
CREATE UNLOGGED TABLE canvas.room_lease (
 project_id uuid PRIMARY KEY,
 replica text NOT NULL CHECK (length(replica) BETWEEN 1 AND 64),
 token uuid NOT NULL,
 expires_at timestamptz NOT NULL
);
