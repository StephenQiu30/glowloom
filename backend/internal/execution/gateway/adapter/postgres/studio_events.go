package postgres

import (
	"context"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

// StudioEvents multiplexes one dedicated LISTEN connection per API router.
// A full mailbox means a fresh snapshot is already scheduled.
type StudioEvents struct {
	mu      sync.Mutex
	clients map[chan string]uuid.UUID
	stop    context.CancelFunc
}

// Subscribe registers a project and returns a release function.
func (h *StudioEvents) Subscribe(db *gorm.DB, p uuid.UUID) (<-chan string, func()) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.clients == nil {
		h.clients = make(map[chan string]uuid.UUID)
	}
	ch := make(chan string, 1)
	h.clients[ch] = p
	if len(h.clients) == 1 {
		ctx, cancel := context.WithCancel(context.Background())
		h.stop = cancel
		go h.run(ctx, db)
	}
	return ch, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		delete(h.clients, ch)
		if len(h.clients) == 0 {
			h.stop()
		}
	}
}
func (h *StudioEvents) wake(p uuid.UUID, kind string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for ch, id := range h.clients {
		if p == uuid.Nil || p == id {
			select {
			case ch <- kind:
			default:
				select {
				case <-ch:
				default:
				}
				ch <- "resync"
			}
		}
	}
}
func (h *StudioEvents) run(ctx context.Context, db *gorm.DB) {
	d, ok := db.Dialector.(*postgres.Dialector)
	if !ok || d.DSN == "" {
		return
	}
	for ctx.Err() == nil {
		h.listen(ctx, d.DSN)
		select {
		case <-ctx.Done():
			return
		case <-time.After(2 * time.Second):
		}
	}
}
func (h *StudioEvents) listen(ctx context.Context, dsn string) {
	conn, err := pgx.Connect(ctx, dsn)
	if err != nil {
		return
	}
	defer func() { _ = conn.Close(context.Background()) }()
	if _, err = conn.Exec(ctx, "LISTEN studio_change"); err != nil {
		return
	}
	h.wake(uuid.Nil, "resync")
	for ctx.Err() == nil {
		wait, cancel := context.WithTimeout(ctx, 30*time.Second)
		event, err := conn.WaitForNotification(wait)
		cancel()
		if err != nil {
			if ctx.Err() != nil || !errors.Is(err, context.DeadlineExceeded) {
				return
			}
			probe, stop := context.WithTimeout(ctx, 5*time.Second)
			err = conn.Ping(probe)
			stop()
			if err != nil {
				return
			}
			continue
		}
		raw, kind, ok := strings.Cut(event.Payload, "/")
		if p, err := uuid.Parse(raw); ok && err == nil && p != uuid.Nil {
			switch kind {
			case "tasks", "book", "analysis":
				h.wake(p, kind)
			}
		}
	}
}
