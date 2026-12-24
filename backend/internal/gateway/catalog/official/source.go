// Package official imports published list prices into the existing review catalog.
// Discovery credentials and commercial terms never enter this package.
package official

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"

	"golang.org/x/net/html"
)

const (
	ark  = "volcengine_ark"
	deep = "deepseek"
	open = "openai"
)

var sources = map[string]string{
	ark:  "https://docs.volcengine.com/docs/ark/model-pricing",
	deep: "https://api-docs.deepseek.com/zh-cn/quick_start/pricing",
	open: "https://developers.openai.com/api/docs/pricing/",
}

type rates map[string]string
type book map[string]rates

var decimal = regexp.MustCompile(`^(0|[1-9][0-9]{0,6})(\.[0-9]{1,9})?$`)

func fetch(ctx context.Context, provider string) (book, error) {
	var err error
	for attempt := 0; attempt < 3; attempt++ {
		if attempt > 0 {
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-time.After(time.Duration(attempt) * time.Second):
			}
		}
		var b book
		b, err = readSource(ctx, provider)
		if err == nil {
			return b, nil
		}
	}
	return nil, err
}

func readSource(ctx context.Context, provider string) (book, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, sources[provider], nil)
	if err != nil {
		return nil, err
	}
	client := http.Client{Timeout: 30 * time.Second, CheckRedirect: func(r *http.Request, via []*http.Request) error {
		if len(via) > 3 || r.URL.Scheme != "https" || r.URL.Host != via[0].URL.Host {
			return errors.New("unexpected catalog redirect")
		}
		return nil
	}}
	req.Header.Set("User-Agent", "GlowloomCatalog/1.0")
	req.Header.Set("Accept", "text/html")
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("catalog HTTP %d", resp.StatusCode)
	}
	return parse(provider, resp.Body)
}

func compact(s string) string {
	return strings.Join(strings.Fields(strings.ReplaceAll(s, "\u200b", "")), "")
}
func content(n *html.Node) string {
	var b strings.Builder
	for child := range n.Descendants() {
		if child.Type == html.TextNode {
			b.WriteString(child.Data)
		}
	}
	return compact(b.String())
}
func standard(n *html.Node) bool {
	for parent := range n.Ancestors() {
		for _, a := range parent.Attr {
			if a.Key == "data-value" {
				return a.Val == "standard"
			}
		}
	}
	return false
}
func parse(provider string, source io.Reader) (book, error) {
	const limit = 8 << 20
	r := io.LimitedReader{R: source, N: limit + 1}
	doc, err := html.Parse(&r)
	if err != nil {
		return nil, err
	}
	if r.N == 0 {
		return nil, errors.New("oversize catalog")
	}
	prices := book{}
	for table := range doc.Descendants() {
		if table.Data != "table" || table.Type != html.ElementNode {
			continue
		}
		var rows [][]string
		for row := range table.Descendants() {
			if row.Data != "tr" {
				continue
			}
			var cols []string
			for c := range row.ChildNodes() {
				if c.Data == "td" || c.Data == "th" {
					cols = append(cols, content(c))
				}
			}
			if len(cols) > 0 {
				rows = append(rows, cols)
			}
		}
		if len(rows) < 2 {
			continue
		}
		header := strings.Join(rows[0], "|")
		switch {
		case provider == ark && header == "模型|输出视频分辨率|在线推理单价输入不含视频元/Mtoken|在线推理单价输入包含视频元/Mtoken":
			err = videoRows(prices, rows[1:])
		case provider == ark && header == "模型名称|输入图单价元/张|输出图单价元/张":
			err = imageRows(prices, rows[1:])
		case provider == deep && rows[0][0] == "模型" && strings.Contains(header, "deepseek-"):
			if !strings.Contains(content(doc), "9:00-12:00、14:00-18:00") {
				return nil, errors.New("unknown peak schedule")
			}
			err = deepRows(prices, rows)
		case provider == open && standard(table) && header == "Model|Modality|Input|Output|Cachedinput":
			err = openImageRows(prices, rows[1:])
		case provider == open && standard(table) && strings.Join(rows[1], "|") == "Model|Input|Output|Cachedinput|30mwrite|12hwrite":
			if !strings.Contains(content(doc), "272,000inputtokens") {
				return nil, errors.New("unknown context boundary")
			}
			err = contextRows(prices, rows[2:])
		}
		if err != nil {
			return nil, err
		}
	}
	if len(prices) == 0 {
		return nil, errors.New("no supported official table")
	}
	return prices, nil
}

func (b book) add(id, key, value string) error {
	if id == "" || !decimal.MatchString(value) || strings.Trim(value, "0.") == "" && key != "image.reference" {
		return fmt.Errorf("invalid %s %s", id, key)
	}
	if b[id] == nil {
		b[id] = rates{}
	}
	if _, ok := b[id][key]; ok {
		return fmt.Errorf("ambiguous %s %s", id, key)
	}
	b[id][key] = value
	return nil
}
