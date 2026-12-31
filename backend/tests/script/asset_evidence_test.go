package script_test

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
)

func TestScreenplayAssetEvidenceUsesOneFrozenEpisode(t *testing.T) {
	const cast = "NINA FOX (28) arrives. LEO LANE (31) waits.\n"
	const body = "## EPISODE 2\n### INT. STUDIO – HALL / BOOTH – DAY\n" +
		"Nina enters the hall and taps Leo’s silver watch. Caller ID: Alex.\n" +
		"**LEO (V.O.)**\n\nDid you meet Dana at the plaza?\n\n(quietly)\n\n" +
		"Mara stands outside with a red suitcase.\n" +
		"**NINA**\n\nKim walked away.\n\n" +
		"**JUNE (O.S.)**\n\nPlease wait.\n" +
		"Luca checks his wrist terminal.\n" +
		"May stands beside the door.\n"
	for _, c := range []struct{ kind, name, want string }{
		{"character", "NINA FOX", "Nina enters"},
		{"character", "Leo Lane", "LEO (V.O.)"},
		{"character", "JUNE", "JUNE (O.S.)"},
		{"character", "May", "May stands"},
		{"character", "Nina Sun", ""},
		{"character", "Alex", ""},
		{"character", "Dana", ""},
		{"character", "Kim", ""},
		{"character", "Mara", ""},
		{"character", "Nin", ""},
		{"location", "STUDIO - HALL", "STUDIO – HALL"},
		{"scene", "BOOTH", "BOOTH"},
		{"location", "plaza", ""},
		{"location", "door", ""},
		{"prop", "red suitcase", ""},
		{"prop", "Leo Lane's silver watch", "Leo’s silver watch"},
		{"prop", "Nina's silver watch", ""},
		{"prop", "Luca’s wrist terminal", "Luca checks his wrist terminal"},
		{"prop", "gold watch", ""},
		{"prop", "--'s wrist terminal", ""},
		{"character", "Terminal", ""},
		{"prop", "silver watch", "silver watch"},
		{"other", "Nina", ""},
	} {
		t.Run(c.kind+"/"+c.name, func(t *testing.T) {
			q := domain.ScreenplayAssetEvidence(cast+body, body, c.kind, c.name)
			if c.want == "" {
				require.Empty(t, q)
				return
			}
			require.Contains(t, q, c.want)
			require.Contains(t, body, q)
		})
	}
	for _, excerpt := range []string{"", "Nina enters.", body + body, body + strings.Repeat("x", 8001)} {
		require.Empty(t, domain.ScreenplayAssetEvidence(cast+excerpt, excerpt, "character", "Nina"))
	}
	require.Empty(t, domain.ScreenplayAssetEvidence(cast+"NINA LONG (32) smiles.\n"+body, body, "character", "Nina Fox"))
}

func TestScreenplayAssetEvidenceChinese(t *testing.T) {
	const text = "第一集\n内景 车站 夜\n阿禾穿着风衣走进大厅。\n小米：小雨借了我的书。\n"
	for _, tc := range []struct{ kind, name, quote string }{
		{"character", "阿禾", "阿禾穿着风衣走进大厅。"}, {"character", "小米", "小米"},
		{"character", "小雨", ""}, {"location", "车站", "内景 车站 夜"}, {"prop", "风衣", "阿禾穿着风衣走进大厅。"},
	} {
		require.Equal(t, tc.quote, domain.ScreenplayAssetEvidence(text, text, tc.kind, tc.name))
	}
}

func TestScreenplayAssetSeparatesActionAndPossession(t *testing.T) {
	const cast = "NINA FOX (36) waits. LEO LANE (34) sits. "
	for _, c := range []struct {
		action, kind, name string
		ok                 bool
	}{
		{"Leo waits, with Nina leaning on the rail.", "character", "Nina Fox", true},
		{"Leo and Nina step outside.", "character", "Nina", true},
		{"Nina Fox and Leo Lane walk ahead.", "character", "Nina", true},
		{"Nina and Leo are mentioned in the article.", "character", "Nina", false},
		{"Nina's photo hangs on the wall.", "character", "Nina", false},
		{"Leo lifts an unconscious Nina off the ground.", "character", "Nina", true},
		{"Leo holds Nina’s bag.", "character", "Nina", false},
		{"Leo reads the letter: “Nina stands by the window.”", "character", "Nina", false},
		{"Nina Fox sits on a sofa, rolling her toy truck across the floor.", "prop", "Nina's toy truck", true},
		{"Nina climbs onto the porch and plays with her red kite.", "prop", "Nina's red kite", true},
		{"Nina smirks with pride, but her phone BUZZES.", "prop", "Nina's phone", true},
		{"Nina drops to her knees. Her silver pendant slips from her hand.", "prop", "Nina's silver pendant", true},
		{"Nina leans against the wall and raises her hand to check her pocket watch.", "prop", "Nina's pocket watch", true},
		{"Nina leans beside Leo and checks his phone.", "prop", "Nina's phone", false},
		{"Nina stands by a woman. Her phone rings.", "prop", "Nina's phone", false},
		{"Nina stands next to TWO STRANGERS. Her phone rings.", "prop", "Nina's phone", false},
		{"Nina leans forward. Leo enters. Her phone rings.", "prop", "Nina's phone", false},
		{"Nina stands with her friends and grabs her phone.", "prop", "Nina's phone", false},
		{"Nina smirks as Leo checks her phone.", "prop", "Nina's phone", false},
		{"Nina adjusts her collar, but his phone starts ringing.", "prop", "Nina's phone", false},
		{"Nina stands by the door.\n\nHer phone rings.", "prop", "Nina's phone", false},
		{"Nina grabs Leo's bag.", "prop", "Nina's bag", false},
		{"**LEO**\n\nNina holds her bag.", "prop", "Nina's bag", false},
	} {
		text := "## EPISODE 1\n" + c.action
		got := domain.ScreenplayAssetEvidence(cast+text, text, c.kind, c.name)
		require.Equal(t, c.ok, got != "", c.action)
	}
}

func TestPropEvidenceRequiresAnIdentifiableTitleAndSupportsSettingPrefixes(t *testing.T) {
	const cast = "MARA FOX (26) enters.\n"
	for _, sample := range []struct {
		line, name string
		ok         bool
	}{
		{"Amidst the pouring rain, Mara stares at her dead wrist terminal screen.", "Mara's wrist terminal", true},
		{"Under the dark awning, Mara checks her buzzing phone.", "Mara Fox's phone", true},
		{"During the storm, Mara taps her tablet.", "Mara's tablet", true},
		{"Under the dark awning, Mara checks her buzzing phone.", "Leo's phone", false},
		{"If the line drops, Mara checks her phone.", "Mara's phone", false},
		{"Leo claims, Mara checks her phone.", "Mara's phone", false},
		{"Amidst the pouring rain, she looks at her phone.", "Mara's phone", false},
		{"In the office, Mara holds his phone.", "his phone", false},
		{"She looks at her necklace.", "her necklace", false},
		{"They drop their own bags.", "their own bags", false},
		{"He raises his own glass.", "his own glass", false},
		{"Mara holds her phone.", "phone", true},
		{"Mara holds her phone.", "Mara's phone", true},
	} {
		text := "## EPISODE 1\n" + sample.line
		quote := domain.ScreenplayAssetEvidence(cast+text, text, "prop", sample.name)
		require.Equal(t, sample.ok, quote != "", sample.line+" / "+sample.name)
		if sample.ok {
			require.Equal(t, sample.line, quote)
		}
	}
	text := "## EPISODE 1\nAmidst the pouring rain, Mara stares at her dead wrist terminal screen."
	require.Contains(t, domain.ScreenplayAssetCues(text), domain.AssetCue{Kind: "prop", Basis: "owner", Name: "Mara's wrist terminal", Quote: "Mara stares at her dead wrist terminal"})
}
