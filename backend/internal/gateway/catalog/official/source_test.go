package official

import (
	"maps"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
)

func TestSamples(t *testing.T) {
	d := os.Getenv("GLOWLOOM_PRICE_FIXTURES")
	if d == "" {
		t.Skip()
	}
	for k, f := range map[string]string{ark: "ark", deep: "cn", open: "openai"} {
		file, e := os.Open(filepath.Join(d, f))
		if e != nil {
			t.Fatal(e)
		}
		b, e := parse(k, file)
		if closeErr := file.Close(); closeErr != nil {
			t.Fatal(closeErr)
		}
		if e != nil {
			t.Error(k, e)
		}
		if len(b) != map[string]int{ark: 9, deep: 2, open: 4}[k] {
			t.Fatalf("%s missing rates", k)
		}
		if dsn := os.Getenv("GLOWLOOM_TEST_AI_REBUILD_DSN"); dsn != "" {
			ctx := t.Context()
			db, e := pgx.Connect(ctx, dsn)
			if e != nil {
				t.Fatal(e)
			}
			defer func() {
				if err := db.Close(ctx); err != nil {
					t.Error(err)
				}
			}()
			if e = stage(ctx, db, k, b, true); e != nil {
				t.Fatal(e)
			}
			var before, after int
			count := "select count(*) from catalog.reference_tariff"
			if e = db.QueryRow(ctx, count).Scan(&before); e != nil {
				t.Fatal(e)
			}
			if e = stage(ctx, db, k, b, true); e != nil {
				t.Fatal(e)
			}
			if e = db.QueryRow(ctx, count).Scan(&after); e != nil || before != after {
				t.Fatal("not idempotent", e)
			}
		}
	}
}
func TestReject(t *testing.T) {
	for _, s := range []string{"", "login", "<table></table>"} {
		if _, e := parse(ark, strings.NewReader(s)); e == nil {
			t.Fatal(s)
		}
	}
}

func TestOfficialMetrics(t *testing.T) {
	cases := []struct {
		provider, id, metric, value string
		rows                        [][]string
	}{
		{ark, "doubao-seedance-2.6", "video.reference.720p", "42.00", [][]string{{"模型", "输出视频分辨率", "在线推理单价输入不含视频元/M token", "在线推理单价输入包含视频元/M token"}, {"Doubao-Seedance-2.6", "720p", "70.00", "42.00"}}},
		{deep, "deepseek-flash", "off_peak.output", "4", [][]string{{"模型", "deepseek-flash(1)"}, {"百万tokens输出", "空闲时段", "4元"}, {"高峰时段", "8元"}}},
		{open, "gpt-6-luna", "long.cache_write", "0.25", [][]string{{"Prompt caching"}, {"Model", "Input", "Output", "Cached input", "30m write", "12h write"}, {"gpt-6-luna", "Short $0.10 Long $0.20", "Short $0.50 Long $0.75", "Short $0.01 Long $0.02", "Short $0.125 Long $0.25", "Short $0.25 Long $0.50"}}},
	}
	for _, tc := range cases {
		html := `<div data-value="standard">272,000 input tokens 9:00-12:00、14:00-18:00<table>`
		for _, r := range tc.rows {
			html += "<tr><td>" + strings.Join(r, "</td><td>") + "</td></tr>"
		}
		b, err := parse(tc.provider, strings.NewReader(html+"</table></div>"))
		if err != nil || b[tc.id][tc.metric] != tc.value {
			t.Fatal(tc.id, b, err)
		}
	}
}
func TestChangedReference(t *testing.T) {
	dsn := os.Getenv("GLOWLOOM_TEST_AI_REBUILD_DSN")
	if dsn == "" {
		t.Skip()
	}
	ctx := t.Context()
	db, e := pgx.Connect(ctx, dsn)
	if e != nil {
		t.Fatal(e)
	}
	defer func() {
		if err := db.Close(ctx); err != nil {
			t.Error(err)
		}
	}()
	tx, e := db.Begin(ctx)
	if e != nil {
		t.Fatal(e)
	}
	defer func() {
		if err := tx.Rollback(ctx); err != nil {
			t.Error(err)
		}
	}()
	const query = "select catalog.import_official_tariff('deepseek','deepseek-flash',$1,$2::jsonb)"
	const sample = `{"input":"3.4543","output":"8","cached_input":"0.04","off_peak.input":"1","off_peak.output":"4","off_peak.cached_input":"0.02"}`
	for _, want := range []string{"review", "unchanged"} {
		var got string
		if err := tx.QueryRow(ctx, query, sources[deep], sample).Scan(&got); err != nil || got != want {
			t.Fatal(got, err)
		}
	}
	var rate string
	if err := tx.QueryRow(ctx, `select input_rate::text from catalog.reference_tariff t join catalog.upstream_revision v on v.id=t.upstream_revision_id join catalog.upstream_model u on u.id=v.upstream_model_id where upstream_id='deepseek-flash' and service_tier='deepseek_cn_through_2027' order by snapshot_key desc limit 1`).Scan(&rate); err != nil || rate != "3.4543" {
		t.Fatal(rate, err)
	}
	if _, err := tx.Exec(ctx, query, sources[deep], `{"input":"1"}`); err == nil {
		t.Fatal("missing metrics accepted")
	}
}

func TestStandardImageModalities(t *testing.T) {
	const table = `<table><tr><th>Model</th><th>Modality</th><th>Input</th><th>Output</th><th>Cached input</th></tr><tr><td rowspan="2">gpt-image-2.6-flare</td><td>Image</td><td>$8</td><td>$30</td><td>$2</td></tr><tr><td>Text</td><td>$5</td><td>-</td><td>$1.25</td></tr></table>`
	const standard = `<div data-value="standard">` + table + `</div>`
	doc := standard + `<div data-value="batch">` + strings.ReplaceAll(table, "$8", "$4") + `</div>`
	b, err := parse(open, strings.NewReader(doc))
	if err != nil {
		t.Fatal(err)
	}
	want := rates{"image_input": "8", "input": "5", "output": "30", "cached_input": "1.25", "cached_image_input": "2"}
	if !maps.Equal(b["gpt-image-2.6-flare"], want) {
		t.Fatal(b)
	}
	for _, bad := range []string{strings.ReplaceAll(standard, "$5", "€5"), strings.ReplaceAll(standard, "Text", "Image"), standard + standard} {
		if _, err := parse(open, strings.NewReader(bad)); err == nil {
			t.Fatal("ambiguous image rates accepted")
		}
	}
}

func TestImageReferenceChangeDoesNotMixInputTypes(t *testing.T) {
	dsn := os.Getenv("GLOWLOOM_TEST_AI_REBUILD_DSN")
	if dsn == "" {
		t.Skip()
	}
	ctx := t.Context()
	db, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := db.Close(ctx); err != nil {
			t.Error(err)
		}
	}()
	tx, err := db.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := tx.Rollback(ctx); err != nil {
			t.Error(err)
		}
	}()
	const query = "select catalog.import_official_tariff('openai','gpt-image-2.6-flare',$1,$2::jsonb)"
	const sample = `{"input":"5","output":"30","image_input":"8.123","cached_input":"1.25","cached_image_input":"2"}`
	for _, want := range []string{"review", "unchanged"} {
		var got string
		if err := tx.QueryRow(ctx, query, sources[open], sample).Scan(&got); err != nil || got != want {
			t.Fatal(got, err)
		}
	}
	var textRate, imageRate string
	err = tx.QueryRow(ctx, `select image_tariff->>'unit_price',image_tariff#>>'{official_input_rates,image_input}' from catalog.media_profile m join catalog.upstream_revision v on m.upstream_revision_id=v.id join catalog.upstream_model u on u.id=v.upstream_model_id where upstream_id='gpt-image-2.6-flare' order by snapshot_key desc limit 1`).Scan(&textRate, &imageRate)
	if err != nil || textRate != "5" || imageRate != "8.123" {
		t.Fatal(textRate, imageRate, err)
	}
	if _, err = tx.Exec(ctx, query, sources[open], `{"input":"5","output":"30"}`); err == nil {
		t.Fatal("incomplete tariff accepted")
	}
}
