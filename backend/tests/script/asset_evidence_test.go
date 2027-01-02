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

func TestSilentCharacterRequiresPresentStageAction(t *testing.T) {
	const cast = "JILL STONE (28) enters.\n"
	const head = "## EPISODE 3\n### INT. HALL – NIGHT\n"
	for _, action := range []string{
		"Jill Stone beams, slipping her fingers into his.",
		"Jill hooks a finger into Lee’s collar.",
		"At the door, Jill grips the handle.",
		"Suddenly, Jill rushes out and disappears.",
	} {
		body := head + action
		require.Equal(t, action, domain.ScreenplayAssetEvidence(cast+body, body, "character", "JILL"), action)
	}
	for _, line := range []string{
		"Caller ID: Jill Stone.", "Jill Stone’s handkerchief falls on the ground.",
		"The screen reads “Jill hooks the rope.”", "**LEE**\n\nJill Stone beams, right?",
		"He asks if Jill rushes out.", "Jill Stone's voice filters through.", "Jill beams?", "If I'm gone, Jill rushes out.",
	} {
		body := head + line
		require.Empty(t, domain.ScreenplayAssetEvidence(cast+body, body, "character", "JILL"), line)
	}
	body := head + "Jill beams."
	require.Empty(t, domain.ScreenplayAssetEvidence(cast+"JILL WEST (32) enters.\n"+body, body, "character", "JILL"))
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

func TestActionProofDoesNotConvertQuestionsDenialsOrQuotedClaimsIntoAssets(t *testing.T) {
	for _, line := range []string{
		"If Mira checks her wrist terminal, leave.",
		"Leo never touches Mira's wrist terminal.",
		"Mira checks her wrist terminal?",
		"Mira claims Leo holds Mira's wrist terminal.",
		"Jo reads “Mira checks her wrist terminal.”",
		"Mira's wrist terminal is missing.",
		"**JO**\n\nMira checks her wrist terminal.",
	} {
		body := "## EPISODE 2\n" + line
		for _, name := range []string{"Mira's wrist terminal", "wrist terminal"} {
			require.Empty(t, domain.ScreenplayAssetEvidence(body, body, "prop", name), line)
		}
		for _, cue := range domain.ScreenplayAssetCues(body) {
			require.NotEqual(t, "prop", cue.Kind, line)
		}
	}
	body := "## EPISODE 2\nMira never looks back. Leo checks his wrist terminal. Caller ID: Mira."
	require.Contains(t, domain.ScreenplayAssetEvidence(body, body, "prop", "Leo's wrist terminal"), "Leo checks")
	require.Empty(t, domain.ScreenplayAssetEvidence(body, body, "prop", "Mira's wrist terminal"))
	require.Contains(t, domain.ScreenplayAssetCues(body), domain.AssetCue{Kind: "prop", Basis: "owner", Name: "Leo's wrist terminal", Quote: "Leo checks his wrist terminal"})
}

func TestPhysicalObjectCuesUseLocalActionAndUnambiguousActor(t *testing.T) {
	for _, tc := range []struct{ action, name, basis string }{
		{"Suddenly, a high-speed FLYING CAR hurtles toward the wall.", "high-speed FLYING CAR", "object"},
		{"The flying car from the previous episode swerves sideways.", "flying car", "object"},
		{"Jo Lane steps out of her sleek flying vehicle with a smile.", "Jo Lane's sleek flying vehicle", "owner"},
		{"A cue stick strikes a glowing ball.", "cue stick", "object"},
		{"Mira drops her cue stick, sliding away.", "Mira's cue stick", "owner"},
		{"Mira dries her hands with a towel.", "towel", "object"},
		{"Jo leans back, slowly swirling his glowing drink.", "glowing drink", "object"},
		{"If a flying car hurtles toward the wall, run.", "", ""},
		{"A child in the car hurtles toward the wall.", "", ""},
		{"The flying car from her dream might crash.", "", ""},
		{"Jo never steps out of his flying vehicle.", "", ""},
		{"She dreams of a cue stick striking a ball.", "", ""},
		{"Mira reads “A cue stick strikes a ball.”", "", ""},
		{"Lee stops the boy with a towel.", "", ""},
		{"Jo drops her cue stick case.", "", ""},
	} {
		body := "## EPISODE 3\n" + tc.action
		var props []domain.AssetCue
		for _, c := range domain.ScreenplayAssetCues(body) {
			if c.Kind == "prop" {
				props = append(props, c)
			}
		}
		if tc.name == "" {
			require.Empty(t, props, tc.action)
			continue
		}
		require.Len(t, props, 1, tc.action)
		require.Equal(t, tc.name, props[0].Name)
		require.Equal(t, tc.basis, props[0].Basis)
		require.Contains(t, tc.action, props[0].Quote)
		require.Equal(t, tc.action, domain.ScreenplayAssetEvidence(body, body, "prop", tc.name), tc.name)
	}
}

func TestUnboundGroupAndOwnedDevice(t *testing.T) {
	body := "## EPISODE 2\nAt the exit, his security detail falls in behind him.\nIn the backseat of Driver JO's flying car, MAYA struggles to speak into her wrist terminal."
	require.Empty(t, domain.ScreenplayAssetEvidence(body, body, "character", "his security detail"))
	require.Contains(t, domain.ScreenplayAssetEvidence(body, body, "prop", "Maya's wrist terminal"), "MAYA struggles")
	require.Empty(t, domain.ScreenplayAssetEvidence(body, body, "prop", "Jo's wrist terminal"))
}

func TestPhysicalItemBeforeAnUncertainComparison(t *testing.T) {
	for _, tc := range []struct{ line, name string }{
		{"The iron gate slams open, as if someone is inside.", "iron gate"},
		{"Mia stumbles, holding the glass bottle as she tries to stand.", "glass bottle"},
	} {
		body := "## EPISODE 1\n" + tc.line
		require.Equal(t, tc.line, domain.ScreenplayAssetEvidence(body, body, "prop", tc.name))
	}
}

func TestSilentCharacterActionCue(t *testing.T) {
	const prefix = "EPISODE 1\nINT. BEDROOM – DAY\n"
	const line = "MARA LEWIS stands before a mirror."
	cue := domain.AssetCue{Kind: "character", Basis: "action", Name: "MARA LEWIS", Quote: line}
	require.Contains(t, domain.ScreenplayAssetCues(prefix+line+" CLOSE ON: Gold watch."), cue)
	for _, other := range []string{"If MARA LEWIS stands, leave.", "MARA LEWIS stands here?", "ALEX: MARA LEWIS stands before a mirror.", "“MARA LEWIS stands.”", "MARA LEWIS's watch falls.", "THE CAMERA moves."} {
		for _, c := range domain.ScreenplayAssetCues(prefix + other) {
			require.NotEqual(t, "action", c.Basis, other)
		}
	}
}

func TestPropEvidenceRejectsPeopleAndLocations(t *testing.T) {
	const cast = "NINA FOX (29) enters with 4-year-old KAI LEE.\n### EXT. WATER SHAFT – NIGHT\n"
	const body = "## EPISODE 14\n### EXT. ROAD – DAY\nNina Fox carries Kai and a toy rover past the water shaft.\n" +
		"**LUCY**\n\nStop.\n\nLucy checks Nina's watch.\n### INT. NINA'S CAR – DAY\nLucy closes the door."
	for _, name := range []string{"Kai", "NINA FOX", "Lucy", "WATER SHAFT"} {
		require.Empty(t, domain.ScreenplayAssetEvidence(cast+body, body, "prop", name), name)
	}
	for _, name := range []string{"toy rover", "Nina's watch", "NINA'S CAR"} {
		require.NotEmpty(t, domain.ScreenplayAssetEvidence(cast+body, body, "prop", name), name)
	}
	require.NotEmpty(t, domain.ScreenplayAssetEvidence(cast+body, body, "location", "NINA'S CAR"))
}

func TestCarriedCast(t *testing.T) {
	const cast = "6-year-old LEE MAY and 4-year-old JO FOX wait.\n"
	const head = "## EPISODE 8\n### EXT. ROAD – DAY\n"
	const action = "Nora walks, carrying purple-faced Lee in her arms, blue-lipped Jo on her back."
	for _, name := range []string{"Lee", "JO FOX"} {
		require.Equal(t, action, domain.ScreenplayAssetEvidence(cast+head+action, head+action, "character", name))
	}
	for _, line := range []string{"Nora carries Jo's wallet.", "Nora carries Jo Fox’s toy.", "Nora carries a photo of Jo on her back.", "Nora imagines carrying Jo in her arms.", "Caller ID: Jo."} {
		require.Empty(t, domain.ScreenplayAssetEvidence(cast+head+line, head+line, "character", "Jo"), line)
	}
}

func TestVisibleCallDeviceDoesNotIdentifyItsOwner(t *testing.T) {
	const prefix = "## EPISODE 5\n### EXT. BRIDGE — NIGHT\n"
	for _, tc := range []struct{ line, device string }{
		{"Mira holds onto Sam with one hand, desperately dialing Leon on her wrist terminal.", "wrist terminal"},
		{"Mira calls Leo Sim using her cell phone.", "cell phone"},
		{"On her wrist terminal screen, the dispatch interface reads: “Searching for drivers...”", "wrist terminal"},
		{"A notification flashes on his phone screen.", "phone"},
		{"Rain lashes the bridge. On her wrist terminal screen, the dispatch interface reads: “Searching...”", "wrist terminal"},
	} {
		text := prefix + tc.line
		require.Contains(t, domain.ScreenplayAssetCues(text), domain.AssetCue{Kind: "prop", Basis: "object", Name: tc.device, Quote: tc.device}, tc.line)
		for _, owner := range []string{"Mira", "Leon", "Leo Sim", "Sam"} {
			require.Empty(t, domain.ScreenplayAssetEvidence(text, text, "prop", owner+"'s "+tc.device), tc.line)
		}
	}
	for _, line := range []string{
		"Mira never calls Sam on her wrist terminal.",
		"Mira pretends to be dialing Leon on her phone.",
		"Mira calls Sam on her phone case.",
		"On her phone screen protector, a chip glints.",
		"Mira recalls a call on her phone screen.",
		"**MIRA**\n\nI saw a notification on her phone screen.",
		"Exit sign: “On her wrist terminal screen, a dot appears.”",
	} {
		for _, cue := range domain.ScreenplayAssetCues(prefix + line) {
			require.NotEqual(t, "prop", cue.Kind, line)
		}
	}
}

func TestDisplayDoesNotTurnScreenTextIntoAssetEvidence(t *testing.T) {
	text := "## EPISODE 4\n### INT. STUDIO — DAY\nON HER PHONE SCREEN: BEN checks his wrist terminal."
	require.Empty(t, domain.ScreenplayAssetEvidence(text, text, "prop", "BEN's wrist terminal"))
	require.Empty(t, domain.ScreenplayAssetEvidence(text, text, "character", "BEN"))
	require.Equal(t, []domain.AssetCue{
		{Kind: "prop", Basis: "object", Name: "PHONE", Quote: "PHONE"},
	}, domain.ScreenplayAssetCues(text)[1:])
}
