package official

import (
	"errors"
	"regexp"
	"strings"
)

var (
	videoName = regexp.MustCompile(`^doubao-seedance-[0-9]+[.][0-9]+(-[a-z]+)?$`)
	shortLong = regexp.MustCompile(`^Short\$([0-9.]+)Long\$([0-9.]+)$`)
	image55   = regexp.MustCompile(`^P≤2\.61M：([0-9]+\.[0-9]+)2\.61M<P≤4\.63M：([0-9]+\.[0-9]+)4\.63M<P≤8\.30M：([0-9]+\.[0-9]+)$`)
	imagePro  = regexp.MustCompile(`^单图生成场景：P≤2\.61M：([0-9.]+)P>2\.61M：([0-9.]+)图层拆分场景：P≤2\.61M：([0-9.]+)P>2\.61M：([0-9.]+)$`)
	errShape  = errors.New("unexpected official price table layout")
)

func videoRows(b book, rows [][]string) error {
	var id string
	for _, r := range rows {
		if len(r) == 4 {
			if r[0] != "" {
				id = strings.ToLower(r[0])
			}
			r = r[1:]
		}
		if len(r) != 3 {
			return errShape
		}
		if !videoName.MatchString(id) {
			continue
		}
		if strings.Contains(strings.Join(r, ""), "限时") {
			delete(b, id)
			id = ""
			continue
		}
		for _, res := range strings.Split(strings.ToLower(r[0]), "、") {
			if err := b.add(id, "video.output."+res, r[1]); err != nil {
				return err
			}
			if err := b.add(id, "video.reference."+res, r[2]); err != nil {
				return err
			}
		}
	}
	return nil
}

func imageRows(b book, rows [][]string) error {
	for _, r := range rows {
		if len(r) != 3 {
			continue
		}
		id := strings.ToLower(r[0])
		var values, keys []string
		switch id {
		case "doubao-seedream-5.5":
			values = image55.FindStringSubmatch(r[2])
			keys = []string{"2610000", "4630000", "8300000"}
		case "doubao-seedream-5.0-pro":
			if !strings.HasPrefix(r[1], "首张免费第2张起：") {
				return errShape
			}
			r[1] = strings.TrimPrefix(r[1], "首张免费第2张起：")
			values = imagePro.FindStringSubmatch(r[2])
			keys = []string{"2610000", "0", "layer.2610000", "layer.0"}
		case "doubao-seedream-5.0-flash":
			if r[1] != "免费" {
				return errShape
			}
			r[1] = "0"
			values = []string{"", r[2]}
			keys = []string{"0"}
		default:
			continue
		}
		if len(values) != len(keys)+1 {
			return errShape
		}
		if err := b.add(id, "image.reference", r[1]); err != nil {
			return err
		}
		for i, key := range keys {
			if !strings.Contains(key, ".") {
				key = "output." + key
			}
			if err := b.add(id, "image."+key, values[i+1]); err != nil {
				return err
			}
		}
	}
	return nil
}

func deepRows(b book, rows [][]string) error {
	ids := rows[0][1:]
	var metric string
	for _, r := range rows[1:] {
		if len(r) <= len(ids) {
			continue
		}
		n := len(r) - len(ids) - 1
		switch r[n] {
		case "空闲时段":
			if n < 1 {
				return errShape
			}
			metric = map[string]string{"百万tokens输入（缓存命中）": "cached_input", "百万tokens输入（缓存未命中）": "input", "百万tokens输出": "output"}[r[n-1]]
		case "高峰时段":
		default:
			continue
		}
		if metric == "" {
			return errShape
		}
		for i, col := range ids {
			id, _, _ := strings.Cut(col, "(")
			v := r[n+1+i]
			if !strings.HasSuffix(v, "元") {
				return errShape
			}
			key := metric
			if r[n] == "空闲时段" {
				key = "off_peak." + key
			}
			if err := b.add(id, key, strings.TrimSuffix(v, "元")); err != nil {
				return err
			}
		}
		if r[n] == "高峰时段" {
			metric = ""
		}
	}
	return nil
}

func contextRows(b book, rows [][]string) error {
	for _, r := range rows {
		if r[0] != "gpt-6-luna" && r[0] != "gpt-6.2-sol" {
			continue
		}
		if len(r) != 6 {
			return errShape
		}
		for i, key := range []string{"input", "output", "cached_input", "cache_write"} {
			m := shortLong.FindStringSubmatch(r[i+1])
			if m == nil {
				return errShape
			}
			if err := b.add(r[0], key, m[1]); err != nil {
				return err
			}
			if err := b.add(r[0], "long."+key, m[2]); err != nil {
				return err
			}
		}
	}
	return nil
}
