package postgres

import (
	"sort"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
)

// Only a project write materializes its selected preset. Library reads never
// provision records or attach personal media to official styles.
func officialStyles(scope uuid.UUID) []styleLibraryRow {
	rows := []styleLibraryRow{
		{Name: "好莱坞电影风格", Category: "realistic", PromptFragment: "写实电影摄影，细腻的自然材质，克制的肤色与饱和度，柔和高光过渡，深邃而保留层次的暗部，精确的轮廓光。"},
		{Name: "霓虹赛博电影风格", Category: "realistic", PromptFragment: "未来都市电影质感，冷青与洋红交错的光源，玻璃和金属表面的霓虹反光，深色阴影中保留细节。"},
		{Name: "冷色调电影风格", Category: "realistic", PromptFragment: "冷灰蓝色调，低饱和写实影像，利落的光影分界，细微胶片颗粒，明暗对比突出主体。"},
		{Name: "复古科幻原子朋克", Category: "realistic", PromptFragment: "复古未来主义，弧形工业轮廓，珐琅与拉丝金属质感，暖白、薄荷绿与橙红配色，胶片摄影。"},
		{Name: "欧美超现实游戏CG渲染风", Category: "3d", PromptFragment: "欧美游戏过场级三维渲染，夸张而可信的体块比例，精细的物理材质与轮廓光，层次鲜明。"},
		{Name: "国漫3D高清渲染风", Category: "3d", PromptFragment: "国漫三维动画，流畅的剪影，细腻建模与织物纹理，柔和的全局光照和通透色彩。"},
		{Name: "日系平涂动漫风", Category: "2d", PromptFragment: "日系二维动画，干净连贯的轮廓线，清透平涂色块，明确的赛璐璐阴影和简洁高光。"},
		{Name: "美式游戏概念艺术动画", Category: "2d", PromptFragment: "美式游戏概念设计，鲜明剪影与几何形状，大块面明暗，富有笔触的边缘和戏剧化色彩。"},
	}
	for i := range rows {
		rows[i].ID = uuid.NewSHA1(scope, []byte("official-style/v1/"+rows[i].Name))
		rows[i].Images = "[]"
		rows[i].Revision = 1
	}
	return rows
}

func withOfficialStyles(rows []styleLibraryRow, scope uuid.UUID, in app.StyleLibraryFilter) []styleLibraryRow {
	if in.Mine != nil && *in.Mine {
		return rows
	}
	seen := map[uuid.UUID]bool{}
	for _, row := range rows {
		seen[row.ID] = true
	}
	for _, row := range officialStyles(scope) {
		if seen[row.ID] || (in.Category != "" && row.Category != in.Category) || !strings.Contains(strings.ToLower(row.Name), strings.ToLower(in.Query)) {
			continue
		}
		if c := in.After; c != nil && (row.Name < c.Name || row.Name == c.Name && row.ID.String() <= c.ID.String()) {
			continue
		}
		rows = append(rows, row)
	}
	sort.Slice(rows, func(i, j int) bool {
		if rows[i].Name == rows[j].Name {
			return rows[i].ID.String() < rows[j].ID.String()
		}
		return rows[i].Name < rows[j].Name
	})
	return rows
}

func ensureOfficialStyle(tx *gorm.DB, org, scope, id uuid.UUID) error {
	for _, row := range officialStyles(scope) {
		if row.ID != id {
			continue
		}
		rec := stylePresetRecord{ID: id, OrgID: org, OwnerScopeID: scope, Name: row.Name, LibraryCategory: &row.Category, StyleType: "realistic", PromptFragment: row.PromptFragment, ReferenceAssetIDs: pgUUIDArray{}}
		if row.Category != "realistic" {
			subtype := "anime_jp"
			if row.Category == "3d" {
				subtype = "cartoon_3d"
			}
			rec.StyleType, rec.StyleSubtype = "stylized", &subtype
		}
		return tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&rec).Error
	}
	return nil
}
