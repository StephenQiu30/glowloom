// Run from backend using its read-only module graph. No HTTP or wall-clock waits.
package limits_test

import (
	"testing"
	"time"

	"golang.org/x/sync/semaphore"
	"golang.org/x/time/rate"
)

func TestLocalLimits(t *testing.T) {
	now := time.Unix(1760000000, 0)
	a := rate.NewLimiter(rate.Every(6*time.Second), 10)
	b := rate.NewLimiter(rate.Every(6*time.Second), 10)
	for i := 1; i <= 11; i++ {
		if allowed := a.AllowN(now, 1); allowed != (i <= 10) {
			t.Fatalf("request %d allowed=%t", i, allowed)
		}
	}
	if a.AllowN(now.Add(5*time.Second), 1) || !a.AllowN(now.Add(6*time.Second), 1) || !b.AllowN(now, 10) {
		t.Fatal("unexpected token refill or shared capacity")
	}
	slots := semaphore.NewWeighted(4)
	if !slots.TryAcquire(3) || !slots.TryAcquire(1) || slots.TryAcquire(1) {
		t.Fatal("unexpected in-flight capacity")
	}
	slots.Release(1)
	if !slots.TryAcquire(1) {
		t.Fatal("released slot not available")
	}
	slots.Release(4)
	t.Log("R1: 10/11, refill at 6s, second limiter admits 10, max in flight 4")
}
