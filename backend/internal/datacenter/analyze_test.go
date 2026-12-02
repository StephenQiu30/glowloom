package datacenter

import (
	"net/url"
	"testing"
	"time"
)

func TestPreviousTrendBucketMatchesReceipts(t *testing.T) {
	asOf := time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)
	tests := []struct {
		compare, interval, to, bucketDay, previousDay, otherDay string
	}{
		{"previous", "day", "2026-11-15", "2026-11-12", "2026-11-06", "2026-11-04"},
		{"previous", "week", "2026-11-17", "2026-11-09", "2026-11-04", "2026-11-09"},
		{"weekday", "day", "2026-11-15", "2026-11-12", "2026-11-05", "2026-11-03"},
		{"weekday", "week", "2026-11-16", "2026-11-09", "2026-11-05", "2026-11-09"},
	}
	for _, test := range tests {
		t.Run(test.compare+"/"+test.interval, func(t *testing.T) {
			criteria, p, err := parse(url.Values{
				"from": {"2026-11-10"}, "to": {test.to},
				"zone": {"UTC"}, "compare": {test.compare}, "interval": {test.interval},
				"metric": {"failure"}, "period": {"previous"}, "day": {test.bucketDay},
			}, asOf)
			if err != nil {
				t.Fatal(err)
			}
			fact := func(id, day string) Fact {
				t.Helper()
				at, err := time.Parse(dayLayout, day)
				if err != nil {
					t.Fatal(err)
				}
				return Fact{Kind: "operation", Key: id, TaskID: id, Status: "failed", At: at}
			}
			facts := []Fact{
				fact("previous", test.previousDay),
				fact("other", test.otherDay),
				fact("current", "2026-11-12"),
			}
			report := Report{Criteria: criteria, AsOf: asOf, Authority: Authority{Details: true}}
			summarize(&report, p, facts, nil, false)
			for _, bucket := range report.Trend {
				if bucket.Day != test.bucketDay {
					continue
				}
				if bucket.Previous != report.Total || report.Total != 1 || len(report.Rows) != 1 || report.Rows[0].Key != "previous" {
					t.Fatalf("trend bucket %+v does not match total %d and receipts %+v", bucket, report.Total, report.Rows)
				}
				return
			}
			t.Fatalf("missing trend bucket %s", test.bucketDay)
		})
	}
}
