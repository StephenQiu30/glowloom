package redis_test

import (
	"bufio"
	"fmt"
	"io"
	"net"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	redisclient "github.com/redis/go-redis/v9"
	"github.com/stretchr/testify/require"

	billingapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/application"
	pg "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/postgres"
	gatewayredis "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/adapter/redis"
)

// miniRESP serves basic Redis GET/SET/INCR/EXPIRE commands in memory for isolated unit tests.
type miniRESP struct {
	ln   net.Listener
	mu   sync.Mutex
	kv   map[string]string
	done chan struct{}
}

func startMiniRESP(t *testing.T) *miniRESP {
	t.Helper()
	var listener net.ListenConfig
	ln, err := listener.Listen(t.Context(), "tcp", "127.0.0.1:0")
	require.NoError(t, err)
	srv := &miniRESP{ln: ln, kv: make(map[string]string), done: make(chan struct{})}
	go srv.serve()
	t.Cleanup(func() {
		close(srv.done)
		_ = ln.Close()
	})
	return srv
}

func (s *miniRESP) addr() string { return s.ln.Addr().String() }

func (s *miniRESP) serve() {
	for {
		conn, err := s.ln.Accept()
		if err != nil {
			return
		}
		go s.handle(conn)
	}
}

func (s *miniRESP) handle(conn net.Conn) {
	defer func() { _ = conn.Close() }()
	r := bufio.NewReader(conn)
	w := bufio.NewWriter(conn)
	for {
		args, err := readRESPArray(r)
		if err != nil {
			return
		}
		if len(args) == 0 {
			continue
		}
		resp := s.exec(args)
		if _, err := w.WriteString(resp); err != nil || w.Flush() != nil {
			return
		}
	}
}

func (s *miniRESP) exec(args []string) string {
	cmd := strings.ToUpper(args[0])
	switch cmd {
	case "HELLO":
		return "-ERR unknown command 'HELLO'\r\n"
	case "CLIENT", "PING":
		return "+OK\r\n"
	case "GET":
		if len(args) < 2 {
			return "$-1\r\n"
		}
		s.mu.Lock()
		v, ok := s.kv[args[1]]
		s.mu.Unlock()
		if !ok {
			return "$-1\r\n"
		}
		return fmt.Sprintf("$%d\r\n%s\r\n", len(v), v)
	case "SET":
		if len(args) < 3 {
			return "-ERR wrong args\r\n"
		}
		s.mu.Lock()
		s.kv[args[1]] = args[2]
		s.mu.Unlock()
		return "+OK\r\n"
	case "INCR":
		if len(args) < 2 {
			return "-ERR wrong args\r\n"
		}
		s.mu.Lock()
		n, _ := strconv.ParseInt(s.kv[args[1]], 10, 64)
		n++
		s.kv[args[1]] = strconv.FormatInt(n, 10)
		s.mu.Unlock()
		return fmt.Sprintf(":%d\r\n", n)
	case "EXPIRE":
		return ":1\r\n"
	default:
		return "+OK\r\n"
	}
}

func readRESPArray(r *bufio.Reader) ([]string, error) {
	line, err := r.ReadString('\n')
	if err != nil {
		return nil, err
	}
	if !strings.HasPrefix(line, "*") {
		return strings.Fields(line), nil
	}
	count, err := strconv.Atoi(strings.TrimSpace(line[1:]))
	if err != nil {
		return nil, err
	}
	out := make([]string, 0, count)
	for range count {
		lenLine, err := r.ReadString('\n')
		if err != nil {
			return nil, err
		}
		n, err := strconv.Atoi(strings.TrimSpace(strings.TrimPrefix(lenLine, "$")))
		if err != nil {
			return nil, err
		}
		buf := make([]byte, n+2)
		if _, err := io.ReadFull(r, buf); err != nil {
			return nil, err
		}
		out = append(out, string(buf[:n]))
	}
	return out, nil
}

func TestHeatmapCacheAdminAndPersonalLifecycle(t *testing.T) {
	srv := startMiniRESP(t)
	client := redisclient.NewClient(&redisclient.Options{
		Addr:     srv.addr(),
		Protocol: 2,
	})
	t.Cleanup(func() { _ = client.Close() })

	cache := gatewayredis.NewHeatmapCache(client)
	ctx := t.Context()
	scopeID := uuid.New()

	_, ok, err := cache.GetAdminHeatmap(ctx, 0, nil)
	require.NoError(t, err)
	require.False(t, ok)

	report := pg.CreditHeatmapReport{
		Finance:        true,
		AsOf:           time.Now().UTC(),
		Today:          "2026-12-04",
		Year:           2026,
		FirstYear:      2025,
		TotalSpent:     "320",
		TotalGranted:   "500",
		TotalPurchased: "1000",
		PeakDay:        "2026-12-03",
		PeakDaySpent:   "180",
		ActiveDays:     2,
		TotalEvents:    5,
		Days: []pg.CreditHeatmapDay{
			{Day: "2026-12-03", Spent: "180", Frozen: "0", Released: "0", Granted: "500", Purchased: "1000", Events: 5},
		},
		HourlyMatrix: []pg.CreditHeatmapSlot{},
	}
	require.NoError(t, cache.PutAdminHeatmap(ctx, 0, nil, report))

	// Both default year (0) and explicit year (2026) hit Redis without hitting Postgres.
	gotDefault, ok, err := cache.GetAdminHeatmap(ctx, 0, nil)
	require.NoError(t, err)
	require.True(t, ok)
	require.Equal(t, "1000", gotDefault.TotalPurchased)
	require.Equal(t, "320", gotDefault.TotalSpent)

	gotExplicit, ok, err := cache.GetAdminHeatmap(ctx, 2026, nil)
	require.NoError(t, err)
	require.True(t, ok)
	require.Equal(t, 2026, gotExplicit.Year)

	personal := billingapp.PersonalCreditActivity{
		Year:      2026,
		FirstYear: 2025,
		Today:     "2026-12-04",
		Days:      []billingapp.CreditDay{{Day: "2026-12-03", Credits: "42"}},
	}
	require.NoError(t, cache.PutPersonalActivity(ctx, scopeID, 0, personal))
	gotPersonal, ok, err := cache.GetPersonalActivity(ctx, scopeID, 2026)
	require.NoError(t, err)
	require.True(t, ok)
	require.Equal(t, "42", gotPersonal.Days[0].Credits)

	// Invalidating scope bumps epochs for both that user's personal calendar and admin calendar.
	require.NoError(t, cache.InvalidateScope(ctx, scopeID))
	_, ok, err = cache.GetAdminHeatmap(ctx, 0, nil)
	require.NoError(t, err)
	require.False(t, ok)
	_, ok, err = cache.GetPersonalActivity(ctx, scopeID, 2026)
	require.NoError(t, err)
	require.False(t, ok)
}
