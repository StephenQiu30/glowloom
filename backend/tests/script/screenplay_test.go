package script_test

import (
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
)

func TestEpisodeHeadingDoesNotBecomeScene(t *testing.T) {
	for _, title := range []string{"## EPISODE 9", "第９集 雨", "**Chapter 3**"} {
		heading := "### I/E. " + strings.Repeat("LONG NAME ", 9) + "– DAY"
		body := title + "\n\n" + heading + "\nRain.\n### EXT. PARK\nWind."
		episode := domain.Episode{ID: uuid.New(), End: len([]rune(body)), Title: title}
		lines, err := domain.EpisodeLines(episode, body)
		require.NoError(t, err)
		choices := make([]domain.LineChoice, len(lines))
		for i, line := range lines {
			choices[i] = domain.LineChoice{Key: line.Key, Type: line.Suggested}
		}
		doc, err := domain.ClassifyEpisode(episode, lines, choices)
		require.NoError(t, err)
		require.Len(t, doc.Scenes, 2)
		require.Equal(t, heading, doc.Scenes[0].Heading)
		require.Equal(t, len([]rune(title))+2, doc.Scenes[0].Start)
		require.True(t, domain.RestoreLineChoices(episode, lines, doc))
		_, err = domain.ClassifyEpisode(episode, lines[:1], choices[:1])
		require.ErrorIs(t, err, domain.ErrInvalidStructure)
		choices[0].Key = uuid.New()
		_, err = domain.ClassifyEpisode(episode, lines, choices)
		require.ErrorIs(t, err, domain.ErrInvalidStructure)
	}
	episode := domain.Episode{ID: uuid.New(), End: 10}
	lines, err := domain.EpisodeLines(episode, "Rain falls")
	require.NoError(t, err)
	doc, err := domain.ClassifyEpisode(episode, lines, []domain.LineChoice{{Key: lines[0].Key, Type: "action"}})
	require.NoError(t, err)
	require.Equal(t, "Rain falls", doc.Scenes[0].Items[0].Content)
}

func TestEnglishDirectionsAreNotSpeakers(t *testing.T) {
	for _, raw := range []string{"CLOSE ON: her face", "QUICK INTERCUT: a car", "SLOW-MOTION: a bird", "ON HOLOGRAPHIC TERMINAL: credits", "MATCH CUT TO: a hand", "Leo’s hazy POV: a boat", "BALANCE: 2 CREDITS.", "SIGNAL FAILURE IN: 2 SECONDS.", "DEEP INSIDE THE BUILDING: a door", "SEQUENCE #2: he runs", "A long silence as he looks at: a hand."} {
		ls, err := domain.AnalyzeEpisodeBody(domain.Episode{End: len([]rune(raw))}, raw)
		require.NoError(t, err)
		require.Equal(t, "action", ls[0].Suggested, raw)
	}
	for _, raw := range []string{"ALICE: Hello", "Mr. Smith: Morning", "林：好", "**ALICE**\n\nCLOSE ON: her face"} {
		ls, err := domain.AnalyzeEpisodeBody(domain.Episode{End: len([]rune(raw))}, raw)
		require.NoError(t, err)
		if strings.Contains(raw, "\n") {
			require.Len(t, ls, 2)
			continue
		}
		require.Equal(t, "dialogue", ls[0].Suggested, raw)
	}
}

func TestEnglishCharacterAndPropSuggestions(t *testing.T) {
	a, b, p := uuid.New(), uuid.New(), uuid.New()
	idx, err := domain.IndexSubjects([]domain.SceneSubject{
		{ID: a, VersionID: uuid.New(), Kind: "character", Name: "Leo Park", Aliases: []string{"Leo", "LEO"}},
		{ID: b, VersionID: uuid.New(), Kind: "character", Name: "Mae Park", Aliases: []string{"Mae"}},
		{ID: p, VersionID: uuid.New(), Kind: "prop", Name: "Leo’s wristband"},
	})
	require.NoError(t, err)
	line := domain.SceneLine{Key: uuid.New(), Type: "action", Text: "LEO PARK uses his shoulders to hoist MAE PARK upward. Mae frantically taps on Leo's wristband."}
	facts := idx.Suggestions([]domain.SceneLine{line}, domain.SceneDecision{})
	pairs := map[string][2]uuid.UUID{}
	for _, f := range facts {
		require.True(t, line.CheckQuote(f.Quotes[0]))
		if f.ObjectID != nil {
			pairs[f.Relation] = [2]uuid.UUID{f.SubjectID, *f.ObjectID}
		}
	}
	require.Equal(t, map[string][2]uuid.UUID{"protects": {a, b}, "uses": {b, p}}, pairs)
	for _, text := range []string{"Leo never taps on Leo’s wristband.", "If Mae uses Leo's wristband, the door opens.", "Mae says \"Leo uses Leo’s wristband.\"", "Ameander holds Leo's wristband."} {
		line.Text = text
		for _, f := range idx.Suggestions([]domain.SceneLine{line}, domain.SceneDecision{}) {
			require.Nil(t, f.ObjectID)
		}
	}
	line = domain.SceneLine{Key: uuid.New(), Speaker: "MAE (V.O.)", Type: "voiceover", Text: "🎬 Cleo calls LEO."}
	hits := idx.Matches(line)
	require.Len(t, hits, 2)
	for _, hit := range hits {
		require.True(t, line.CheckQuote(hit.Quote))
	}
	facts = idx.Suggestions([]domain.SceneLine{line}, domain.SceneDecision{})
	require.Len(t, facts, 2)
	require.Equal(t, b, facts[0].SubjectID)
	require.Equal(t, "voice", facts[0].Relation)
	require.Equal(t, "mentioned", facts[1].Relation)
}

func TestConfirmedUsageCountsForBothEndpoints(t *testing.T) {
	a, p := uuid.New(), uuid.New()
	idx, err := domain.IndexSubjects([]domain.SceneSubject{{ID: a, VersionID: uuid.New(), Kind: "character", Name: "Mae"}, {ID: p, VersionID: uuid.New(), Kind: "prop", Name: "Key"}})
	require.NoError(t, err)
	ep := domain.Episode{ID: uuid.New(), SeqNo: 1}
	item := domain.StructureItem{Key: uuid.New(), Type: domain.StructureItemTypeAction, Content: "Mae uses Key."}
	scene := domain.StructureScene{Key: uuid.New(), SeqNo: 1, Items: []domain.StructureItem{item}}
	structure := &domain.EpisodeStructure{ID: uuid.New(), VersionNo: 1, Document: domain.StructureDocument{Scenes: []domain.StructureScene{scene}}}
	d := domain.SceneDecision{Status: "verified", Reviewed: []uuid.UUID{scene.Key, item.Key}, Facts: []domain.OccurrenceDecision{{Kind: "character", SubjectID: a, Relation: "uses", ObjectID: &p, Narrative: "present", Polarity: "positive", Quotes: []domain.SceneQuote{{LineKey: item.Key, Field: "text", Text: item.Content, End: len(item.Content)}}}}}
	require.NoError(t, idx.ValidateSceneDecision(scene, d))
	loc := app.ReviewLocation{Episode: ep.ID, Scene: scene.Key}
	book := app.ReviewBook{Index: idx, Episodes: []app.ReviewEpisode{{Head: ep, Structure: structure}}, Decisions: map[app.ReviewLocation]app.SceneReview{loc: {Parser: domain.ReviewParser, VersionNo: 1, ContextHash: idx.ReviewContext(scene, d), Decision: d}}}
	for _, id := range []uuid.UUID{a, p} {
		page, err := book.Page(app.OccurrenceQuery{SubjectID: &id, Relation: "uses"})
		require.NoError(t, err)
		require.Len(t, page.Items, 1)
		require.Equal(t, 1, page.VisibleScenes)
	}
}

func TestGivenNameCueIsOnlyASuggestion(t *testing.T) {
	names := []domain.SceneSubject{{ID: uuid.New(), VersionID: uuid.New(), Kind: "character", Name: "Leo Park"}, {ID: uuid.New(), VersionID: uuid.New(), Kind: "character", Name: "Leo Ryan"}}
	line := domain.SceneLine{Key: uuid.New(), Speaker: " LEO (CONT'D)", Text: "Leo.", Type: "dialogue"}
	for _, count := range []int{1, 2} {
		idx, err := domain.IndexSubjects(names[:count])
		require.NoError(t, err)
		hits := idx.Matches(line)
		require.Len(t, hits, 1)
		require.True(t, line.CheckQuote(hits[0].Quote))
		require.Len(t, hits[0].Candidates, count)
		facts := idx.Suggestions([]domain.SceneLine{line}, domain.SceneDecision{})
		if count == 1 {
			require.Len(t, facts, 1)
			require.Equal(t, "voice", facts[0].Relation)
		} else {
			require.Empty(t, facts)
		}
		require.Nil(t, line.BoundID)
		require.Empty(t, idx.Entries[names[0].ID].Aliases)
	}
}

func TestScreenplayAssetCuesPreserveEvidenceAndSeparateOwners(t *testing.T) {
	body := "## EPISODE 4\r\n### I/E. RIVER ROAD / LEO’S CAR – NIGHT\r\n**RIN (O.S.)**\r\n\r\nLeo's watch was expensive.\n**RIN (CONT'D)**\n\nGo.\n**TERMINAL (V.O.)**\n\nOnline.\nMira taps Leo’s wristband. Leo raises his own wrist terminal. Rin holds her phone.\nCLOSE ON: a door.\n"
	cues := domain.ScreenplayAssetCues(body)
	var got []string
	for _, v := range cues {
		require.Contains(t, body, v.Quote)
		got = append(got, v.Kind+"/"+v.Basis+"/"+v.Name)
	}
	require.ElementsMatch(t, []string{"scene/heading/RIVER ROAD", "scene/heading/LEO’S CAR", "prop/owner/LEO’S CAR", "character/speech/RIN", "prop/owner/Leo’s wristband", "prop/owner/Leo's wrist terminal", "prop/owner/Rin's phone"}, got)
	require.Empty(t, domain.ScreenplayAssetCues("**RIN**\n\nGo."))
	require.Empty(t, domain.ScreenplayAssetCues("## EPISODE 4\n\nHe holds her phone. The museum displays a watch. Leo tells Mira about his phone. She smiles.\n**MOMENTS LATER**\n\nRain falls."))
}

func TestScreenplayAssetCuesAvoidCrossEpisodeAndNonHumanSpeakers(t *testing.T) {
	body := "第1集\n内景：大厅 – 夜\n阿夏（画外音）：走。\n旁白：回忆。\n字幕：明天。\n"
	cues := domain.ScreenplayAssetCues(body)
	require.Len(t, cues, 2)
	require.Equal(t, "大厅", cues[0].Name)
	require.Equal(t, "voice", cues[1].Basis)
	require.Equal(t, "阿夏", cues[1].Name)
	require.Empty(t, domain.ScreenplayAssetCues(body+"\n第2集\n小白：早。"))
}

func TestShortActionRequiresFullActorInSameParagraph(t *testing.T) {
	a, b, p := uuid.New(), uuid.New(), uuid.New()
	subjects := []domain.SceneSubject{
		{ID: a, VersionID: uuid.New(), Kind: "character", Name: "LEO PARK"},
		{ID: b, VersionID: uuid.New(), Kind: "character", Name: "MAE PARK"},
		{ID: p, VersionID: uuid.New(), Kind: "prop", Name: "Leo’s positioning wristband"},
	}
	idx, err := domain.IndexSubjects(subjects)
	require.NoError(t, err)
	intro := "LEO PARK uses his small shoulders to hoist MAE PARK upward. "
	use := "Mae frantically taps on Leo's positioning wristband, sobbing."
	line := domain.SceneLine{Key: uuid.New(), Type: "action", Text: intro + use}
	facts := idx.Suggestions([]domain.SceneLine{line}, domain.SceneDecision{})
	require.Len(t, facts, 2)
	require.Equal(t, "protects", facts[0].Relation)
	require.Equal(t, "uses", facts[1].Relation)
	require.Equal(t, b, facts[1].SubjectID)
	require.Equal(t, &p, facts[1].ObjectID)
	require.Len(t, facts[1].Quotes, 2)
	for _, q := range facts[1].Quotes {
		require.True(t, line.CheckQuote(q))
	}
	require.Equal(t, "MAE PARK", facts[1].Quotes[1].Text)
	for _, text := range []string{use, intro + "If " + use, intro + "Mae never taps on Leo's positioning wristband.", intro + "Mae taps on Leo's positioning wristband?", intro + `Mae says "` + use + `"`, intro + "Mae Parkes taps on Leo's positioning wristband."} {
		line.Text = text
		for _, f := range idx.Suggestions([]domain.SceneLine{line}, domain.SceneDecision{}) {
			require.NotEqual(t, "uses", f.Relation, text)
		}
	}
	line.Text = intro + use
	ambig, err := domain.IndexSubjects(append(subjects, domain.SceneSubject{ID: uuid.New(), VersionID: uuid.New(), Kind: "character", Name: "Mae Hart"}))
	require.NoError(t, err)
	for _, f := range ambig.Suggestions([]domain.SceneLine{line}, domain.SceneDecision{}) {
		require.NotEqual(t, "uses", f.Relation)
	}
}

func TestVisualObjectCuesDoNotAssignOwnership(t *testing.T) {
	body := "## EPISODE 2\nMara stands by a mirror. CLOSE ON: Tailored suit and belt. Antique gold watch.\nHe lifts his arm to check his antique gold watch.\nCLOSE ON: a silver pendant.\n"
	cues := domain.ScreenplayAssetCues(body)
	require.Len(t, cues, 2)
	for i, want := range []string{"Antique gold watch", "silver pendant"} {
		require.Equal(t, domain.AssetCue{Kind: "prop", Basis: "object", Name: want, Quote: want}, cues[i])
		require.Contains(t, domain.ScreenplayAssetEvidence(body, body, "prop", want), want)
	}
	for _, line := range []string{"He adjusts his collar and raises his wrist to check his antique gold watch.", "She checks her antique gold watch."} {
		cue := domain.ScreenplayAssetCues("## EPISODE 1\n" + line + "\n")
		require.Len(t, cue, 1)
		require.Equal(t, "antique gold watch", cue[0].Name)
		require.Equal(t, "object", cue[0].Basis)
	}
	for _, line := range []string{"Mara checks her silver watch.", "She never checks her gold watch.", "He decides not to check his silver watch.", "If she checks her silver watch, call me.", "CLOSE ON: no gold watch.", "Mara says \"CLOSE ON: a gold watch.\"", "CLOSE ON: Leo's gold watch.", "A diamond ring would be nice.", "**JUNE**\n\nCheck his silver watch.", "He should check his silver watch."} {
		for _, c := range domain.ScreenplayAssetCues("## EPISODE 1\n" + line + "\n") {
			require.NotEqual(t, "object", c.Basis, line)
		}
	}
}

func TestUnownedObjectInMotionUsesOnlyTheNounPhrase(t *testing.T) {
	for _, tc := range []struct{ line, object string }{
		{"A model plane falls from the shelf.", "model plane"},
		{"Ray reaches out. The toy steam-train rolls off the edge.", "toy steam-train"},
		{"The armored cargo truck screeches to a halt.", "armored cargo truck"},
		{"A CARGO FREIGHTER speeds away.", "CARGO FREIGHTER"},
		{"The red tablet slides onto the floor.", "red tablet"},
		{"The toy truck never falls.", ""},
		{"Would the red tablet slide away?", ""},
		{"If the model plane falls, let me know.", ""},
		{"The toy plane falls?", ""},
		{"She reads “The toy train rolls away.”", ""},
		{"He imagines the cargo truck speeding away.", ""},
		{"The man falls to his knees.", ""},
		{"The guard holding a tablet falls.", ""},
		{"The child on the train falls.", ""},
		{"The broken phone falls into a box.", "broken phone"},
		{"**NIA**\n\nThe red tablet falls to the floor.", ""},
		{"A toy train station appears.", ""},
		{"A child plays with a toy.", ""},
	} {
		t.Run(tc.line, func(t *testing.T) {
			body := "## EPISODE 3\n" + tc.line + "\n"
			cues := domain.ScreenplayAssetCues(body)
			if tc.object == "" {
				for _, cue := range cues {
					require.NotEqual(t, "prop", cue.Kind)
				}
				return
			}
			require.Equal(t, []domain.AssetCue{{Kind: "prop", Basis: "object", Name: tc.object, Quote: tc.object}}, cues)
			require.Contains(t, domain.ScreenplayAssetEvidence(body, body, "prop", tc.object), tc.object)
		})
	}
}

func TestVehicleInteriorUsesOnlyTheExactNamedVehicle(t *testing.T) {
	for _, tc := range []struct {
		header, name string
		want         bool
	}{
		{"INT. LEO'S ELECTRIC CAR – NIGHT", "LEO'S ELECTRIC CAR", true},
		{"I/E. MAIN ROAD / MIRA’S RACING BIKE – DAY", "MIRA’S RACING BIKE", true},
		{"INT. LEO'S ELECTRIC CAR SHOWROOM – DAY", "LEO'S ELECTRIC CAR", false},
		{"INT. LEO'S ELECTRIC CAR – DAY", "MIRA'S ELECTRIC CAR", false},
		{"EXT. LEO'S ELECTRIC CAR – DAY", "LEO'S ELECTRIC CAR", false},
		{"INT. HIS ELECTRIC CAR – DAY", "HIS ELECTRIC CAR", false},
		{"INT. NORA'S PRIVATE JET – DAY", "NORA'S PRIVATE JET", true},
		{"INT. MIRA'S CAR PARK – DAY", "MIRA'S CAR PARK", false},
	} {
		body := "## EPISODE 6\n### " + tc.header + "\n"
		cues := domain.ScreenplayAssetCues(body)
		var vehicle, place bool
		for _, c := range cues {
			if c.Name != tc.name {
				continue
			}
			switch c.Kind {
			case "scene":
				place = true
			case "prop":
				require.Equal(t, "owner", c.Basis)
				require.Equal(t, tc.name, c.Quote)
				vehicle = true
			}
		}
		require.Equal(t, tc.want, vehicle, tc.header)
		if tc.want {
			require.True(t, place, tc.header)
		}
		quote := domain.ScreenplayAssetEvidence(body, body, "prop", tc.name)
		require.Equal(t, tc.want, quote != "", tc.header)
		if tc.want {
			require.Contains(t, body, quote)
		}
	}
}

func TestHandledToyAndContentsUseTheVerbatimStageAction(t *testing.T) {
	for _, tc := range []struct {
		line string
		want []string
	}{
		{"Mira opens a window. Jo climbs onto a chair and plays with her rocket-car toy.", []string{"Jo's rocket-car toy"}},
		{"Jo Fox sits by the door, rolling her toy truck back and forth.", []string{"Jo Fox's toy truck"}},
		{"Ray plays with a toy steam-train.", []string{"toy steam-train"}},
		{"Ann rolls her eyes, pulls a few SILVER COINS from her wallet, then flings them away!", []string{"SILVER COINS", "wallet"}},
		{"Mira takes cash out of a purse.", []string{"cash", "purse"}},
		{"Lee never plays with his toy truck.", nil},
		{"Jo watches Alice playing with her toy truck.", []string{"toy truck"}},
		{"If Mira pulls cash from her purse, stop her.", nil},
		{"Mira reads “He takes a coin from his wallet.”", nil},
		{"Jo rolls her toy train ticket into a tube.", nil},
		{"Jo plays with her toy truck driver.", nil},
		{"**MIRA**\n\nHe takes a coin from his wallet.", nil},
	} {
		body := "## EPISODE 2\n" + tc.line + "\n"
		var got []string
		for _, cue := range domain.ScreenplayAssetCues(body) {
			if cue.Kind != "prop" {
				continue
			}
			got = append(got, cue.Name)
			require.Contains(t, tc.line, cue.Quote)
			require.NotEmpty(t, domain.ScreenplayAssetEvidence(body, body, "prop", cue.Name), tc.line)
		}
		require.ElementsMatch(t, tc.want, got, tc.line)
	}
}

func TestOwnedPropSpellingResolvesOperatorWithoutInventingAnOwnerAction(t *testing.T) {
	a, b, p := uuid.New(), uuid.New(), uuid.New()
	subjects := []domain.SceneSubject{
		{ID: a, VersionID: uuid.New(), Kind: "character", Name: "LEO PARK"},
		{ID: b, VersionID: uuid.New(), Kind: "character", Name: "MAE PARK"},
		{ID: p, VersionID: uuid.New(), Kind: "prop", Name: "Leo Park’s wrist terminal"},
	}
	idx, err := domain.IndexSubjects(subjects)
	require.NoError(t, err)
	for _, tc := range []struct{ text, relation string }{
		{"MAE PARK snatches Leo's wrist terminal from his hand.", "holds"},
		{"Mae Park answers Leo’s wrist terminal.", "uses"},
		{"Mae Park checks Leo's wrist terminal and nods.", "uses"},
		{"Leo Park’s wrist terminal vibrates.", ""},
		{"Mae Park checks Leo's wrist terminal case.", ""},
		{"Mae Park never answers Leo's wrist terminal.", ""},
		{"Mae Park snatches Leo's wrist terminal?", ""},
		{"If Mae Park answers Leo's wrist terminal, step out.", ""},
	} {
		line := domain.SceneLine{Key: uuid.New(), Type: "action", Text: tc.text}
		facts := idx.Suggestions([]domain.SceneLine{line}, domain.SceneDecision{})
		if tc.relation == "" {
			require.Empty(t, facts, tc.text)
			continue
		}
		require.Len(t, facts, 1, tc.text)
		require.Equal(t, tc.relation, facts[0].Relation)
		require.Equal(t, b, facts[0].SubjectID)
		require.Equal(t, &p, facts[0].ObjectID)
		require.True(t, line.CheckQuote(facts[0].Quotes[0]))
	}
	require.Empty(t, idx.Entries[p].Aliases)
	for _, other := range []domain.SceneSubject{
		{ID: uuid.New(), VersionID: uuid.New(), Kind: "character", Name: "Leo Lay"},
		{ID: uuid.New(), VersionID: uuid.New(), Kind: "character", Name: "Leo"},
		{ID: uuid.New(), VersionID: uuid.New(), Kind: "prop", Name: "Leo's wrist terminal"},
	} {
		ambiguous, err := domain.IndexSubjects(append(subjects, other))
		require.NoError(t, err)
		line := domain.SceneLine{Key: uuid.New(), Type: "action", Text: "Mae Park holds Leo’s wrist terminal."}
		require.Empty(t, ambiguous.Suggestions([]domain.SceneLine{line}, domain.SceneDecision{}))
	}
	subjects[2].Name = "Leo's wrist terminal"
	short, err := domain.IndexSubjects(subjects)
	require.NoError(t, err)
	line := domain.SceneLine{Key: uuid.New(), Type: "action", Text: "Mae Park taps Leo Park's wrist terminal."}
	got := short.Suggestions([]domain.SceneLine{line}, domain.SceneDecision{})
	require.Len(t, got, 1)
	require.Equal(t, &p, got[0].ObjectID)
}

func TestDialogueDeviceDirectionPreservesOperatorAndOwner(t *testing.T) {
	a, b, p := uuid.New(), uuid.New(), uuid.New()
	entries := []domain.SceneSubject{
		{ID: a, VersionID: uuid.New(), Kind: "character", Name: "MAYA LIN"},
		{ID: b, VersionID: uuid.New(), Kind: "character", Name: "JO LANE"},
		{ID: p, VersionID: uuid.New(), Kind: "prop", Name: "Jo Lane's positioning wristband"},
	}
	idx, err := domain.IndexSubjects(entries)
	require.NoError(t, err)
	for _, tc := range []struct {
		said string
		uses bool
	}{
		{"(shouting into Jo’s positioning wristband) Hello!", true},
		{"(speaking into JO LANE'S positioning wristband) Can you hear me?", true},
		{"(holding Jo's positioning wristband) I cannot call.", false},
		{"(not speaking into Jo's positioning wristband) Hi.", false},
		{"(pretending to shout into Jo's positioning wristband) Hi.", false},
		{"(hesitant) I am screaming into Jo’s positioning wristband.", false},
		{"She talks into Jo's positioning wristband.", false},
	} {
		text := "## EPISODE 2\n**MAYA**\n\n" + tc.said
		line := domain.SceneLine{Key: uuid.New(), Type: "dialogue", Speaker: "MAYA", Text: tc.said}
		found := false
		for _, fact := range idx.Suggestions([]domain.SceneLine{line}, domain.SceneDecision{}) {
			if fact.Relation == "voice" || fact.Relation == "mentioned" {
				continue
			}
			require.Equal(t, "uses", fact.Relation)
			require.Equal(t, a, fact.SubjectID)
			require.Equal(t, &p, fact.ObjectID)
			require.Len(t, fact.Quotes, 2)
			for _, q := range fact.Quotes {
				require.True(t, line.CheckQuote(q))
			}
			found = true
		}
		require.Equal(t, tc.uses, found, tc.said)
		quote := domain.ScreenplayAssetEvidence("JO LANE (30) enters.\n"+text, text, "prop", "Jo Lane's positioning wristband")
		require.Equal(t, tc.uses, quote != "", tc.said)
		require.Empty(t, domain.ScreenplayAssetEvidence(text, text, "prop", "Maya's positioning wristband"))
		props := 0
		for _, c := range domain.ScreenplayAssetCues(text) {
			if c.Kind == "prop" {
				props++
				require.Equal(t, "owner", c.Basis)
				require.Contains(t, tc.said, c.Quote)
			}
		}
		require.Equal(t, tc.uses, props == 1, tc.said)
	}
}
func TestCameraDirectionsProvideObjectsNotSpeakers(t *testing.T) {
	for _, tc := range []struct {
		action, prop string
		visible      bool
	}{
		{"CLOSE ON JO'S WRIST TERMINAL: The display flashes.", "JO'S WRIST TERMINAL", true},
		{"Jo's hazy POV: Mia wipes her face with a towel, glancing down.", "towel", true},
		{"Jo's dream POV: Mia wipes her face with a towel, glancing down.", "towel", false},
		{"Mia reads “Jo’s wrist terminal”.", "Jo’s wrist terminal", false},
		{"CAPTION: Jo's wrist terminal.", "Jo's wrist terminal", false},
		{"CLOSE ON JO'S WRIST TERMINAL: “Mia's phone is here”", "Mia's phone", false},
	} {
		text := "## EPISODE 3\n" + tc.action
		found := false
		for _, c := range domain.ScreenplayAssetCues(text) {
			require.NotEqual(t, "character", c.Kind)
			if c.Name == tc.prop {
				require.Contains(t, tc.action, c.Quote)
				found = true
			}
		}
		require.Equal(t, tc.visible, found, tc.action)
		require.Equal(t, tc.visible, domain.ScreenplayAssetEvidence(text, text, "prop", tc.prop) != "", tc.action)
	}
}

func TestFlashbackMarkersSurviveHeadingsWithoutChangingPresentCustody(t *testing.T) {
	a, b, p := uuid.New(), uuid.New(), uuid.New()
	people := []domain.SceneSubject{
		{ID: a, VersionID: uuid.New(), Kind: "character", Name: "Mae"},
		{ID: b, VersionID: uuid.New(), Kind: "character", Name: "Lee"},
		{ID: p, VersionID: uuid.New(), Kind: "prop", Name: "Lee's watch"},
	}
	idx, err := domain.IndexSubjects(people)
	require.NoError(t, err)
	for _, begin := range []string{"FLASHBACK BEGINS", "**FLASHBACK BEGINS (FOOTAGE)**", "FLASHBACK BEGINS – EARLIER THAT DAY"} {
		body := "## EPISODE 2\n### INT. CAR – DAY\nLee holds Lee's watch.\n" + begin + "\n### EXT. BAY – NIGHT\nMae grabs Lee's watch.\n**MAE**\n\n(screaming into Lee's watch) Help!\n### INT. HALL – NIGHT\n**LEE**\n\nEND FLASHBACK is a phrase.\nMae checks Lee's watch.\nEND FLASHBACK\n### INT. CAR – DAY\nMae grabs Lee's watch."
		head := domain.Episode{ID: uuid.New(), SeqNo: 2, End: len([]rune(body))}
		lines, err := domain.EpisodeLines(head, body)
		require.NoError(t, err)
		choices := make([]domain.LineChoice, len(lines))
		ep := app.ReviewEpisode{Head: head}
		for i, line := range lines {
			choices[i] = domain.LineChoice{Key: line.Key, Type: line.Suggested}
			ep.Raw = append(ep.Raw, app.StoryLine{Line: domain.CandidateLine(line), Part: 1 + i/3})
		}
		doc, err := domain.ClassifyEpisode(head, lines, choices)
		require.NoError(t, err)
		require.Len(t, doc.Scenes, 4)
		book := app.ReviewBook{VersionID: uuid.New(), Revision: "v1", Index: idx, Subjects: people, Episodes: []app.ReviewEpisode{ep}}
		for _, structured := range []bool{false, true} {
			if structured {
				s := &domain.EpisodeStructure{ID: uuid.New(), Document: doc}
				book.Episodes[0].Structure = s
				sheet, err := book.Sheet(s.ID, doc.Scenes[2].Key)
				require.NoError(t, err)
				require.NotEmpty(t, sheet.Suggestions)
				for _, v := range sheet.Suggestions {
					require.Equal(t, "flashback", v.Narrative)
				}
				single, err := book.Page(app.OccurrenceQuery{Timeline: true, EpisodeID: &head.ID, SceneKey: &doc.Scenes[1].Key})
				require.NoError(t, err)
				require.NotEmpty(t, single.Items)
				for _, v := range single.Items {
					require.Equal(t, "flashback", v.Narrative)
				}
			}
			page, err := book.Page(app.OccurrenceQuery{Timeline: true, Relation: "holds"})
			require.NoError(t, err)
			require.Len(t, page.Items, 3)
			require.Equal(t, "present", page.Items[0].Narrative)
			require.Equal(t, "flashback", page.Items[1].Narrative, begin)
			require.Nil(t, page.Items[1].Previous)
			require.Equal(t, "present", page.Items[2].Narrative)
			require.NotNil(t, page.Items[2].Previous)
			require.Equal(t, b, page.Items[2].Previous.Subject.ID)
			uses, err := book.Page(app.OccurrenceQuery{Timeline: true, Relation: "uses", Narrative: "flashback"})
			require.NoError(t, err)
			require.Len(t, uses.Items, 2)
			for _, f := range uses.Items {
				require.True(t, f.Automatic)
				require.Equal(t, a, f.Subject.ID)
				require.Equal(t, p, f.Object.ID)
			}
		}
	}
}
func TestDirectPropHandlingRespectsLabelsAndQualifiedClauses(t *testing.T) {
	a, p, c := uuid.New(), uuid.New(), uuid.New()
	idx, err := domain.IndexSubjects([]domain.SceneSubject{
		{ID: a, VersionID: uuid.New(), Kind: "character", Name: "Mira"},
		{ID: p, VersionID: uuid.New(), Kind: "prop", Name: "Kai's wristband"},
		{ID: c, VersionID: uuid.New(), Kind: "prop", Name: "glass mirror"},
	})
	require.NoError(t, err)
	for _, tc := range []struct {
		text string
		want uuid.UUID
	}{
		{"Mira pulls out Kai’s wristband sealed in an envelope.", p},
		{"Mira pulls out Kai's wristband from a pocket.", p},
		{"Mira holds up a glass mirror.", c},
		{"Mira holds a glass mirror.", c},
		{"Mira grabs a glass mirror from a table.", c},
		{"Mira pulls out a picture of Kai's wristband.", uuid.Nil},
		{"Mira pulls out Kai's wristband case.", uuid.Nil},
		{"Mira holds a glass mirror stand.", uuid.Nil},
		{"Mira never pulls out Kai's wristband.", uuid.Nil},
		{"Mira pulls out Kai's wristband?", uuid.Nil},
		{"If Mira pulls out Kai's wristband, stop.", uuid.Nil},
		{"Mira grabs a Kai's wristband.", uuid.Nil},
		{"Mira holds up a glass mirror if the signal comes.", uuid.Nil},
		{"Mira holds up a glass mirror, if the signal comes.", uuid.Nil},
	} {
		line := domain.SceneLine{Key: uuid.New(), Type: "action", Text: tc.text}
		facts := idx.Suggestions([]domain.SceneLine{line}, domain.SceneDecision{})
		if tc.want == uuid.Nil {
			require.Empty(t, facts, tc.text)
			continue
		}
		require.Len(t, facts, 1, tc.text)
		require.Equal(t, "holds", facts[0].Relation)
		require.Equal(t, a, facts[0].SubjectID)
		require.Equal(t, &tc.want, facts[0].ObjectID)
		require.True(t, line.CheckQuote(facts[0].Quotes[0]))
	}
}

func TestStandaloneFlashbackDirectionsAreNotSpeakers(t *testing.T) {
	body := "## EPISODE 1\n### INT. ROOM - DAY\nFLASHBACK BEGINS\nMae takes a breath.\nEND FLASHBACK\nMae nods."
	lines, err := domain.AnalyzeEpisodeBody(domain.Episode{ID: uuid.New(), End: len([]rune(body))}, body)
	require.NoError(t, err)
	require.Len(t, lines, 6)
	require.True(t, domain.HasJoinedTimeCard([]domain.SourceLine{{Text: "FLASHBACK BEGINS\nMae takes a breath."}}))
	require.False(t, domain.HasJoinedTimeCard(lines))
	for _, line := range lines[2:] {
		require.Equal(t, "action", line.Suggested)
		require.Empty(t, domain.CandidateLine(line).Speaker)
	}
}

func TestShortSpeakerDoesNotResolveCompetingIntroductions(t *testing.T) {
	body := "## EPISODE 2\n### INT. ROOM - DAY\n**MIRA**\n\nHello.\n\nMira taps on her holographic pad."
	book := "MIRA LEE (31) and MIRA PARK (24) enter.\n" + body
	require.Empty(t, domain.ScreenplayAssetEvidence(book, body, "character", "Mira"))
	require.Empty(t, domain.ScreenplayAssetEvidence(book, body, "prop", "Mira's holographic pad"))
	require.Empty(t, domain.ScreenplayAssetEvidence(book, body, "prop", "Mira Lee's holographic pad"))
	for _, cue := range []string{"MIRA LEE", "GUARD 2"} {
		exact := strings.Replace(body, "**MIRA**", "**"+cue+"**", 1)
		require.NotEmpty(t, domain.ScreenplayAssetEvidence(book, exact, "character", cue), cue)
	}
}

func TestNamedPersonalDeviceActionsAndFallingObjects(t *testing.T) {
	for _, tc := range []struct{ line, owner, want string }{
		{"MIRA (60s, an elderly visitor) rushes forward and quickly retrieves her own phone.", "Mira's phone", "MIRA's phone"},
		{"Lian Fox steps forward and retrieves his own wrist terminal.", "Lian Fox's wrist terminal", "Lian Fox's wrist terminal"},
		{"Mira thrusts her wrist terminal in Lian's face.", "Mira's wrist terminal", "Mira's wrist terminal"},
		{"Mira starts RECORDING VIDEO on her wrist terminal.", "Mira's wrist terminal", "Mira's wrist terminal"},
		{"Lian Fox records audio with his own phone.", "Lian Fox's phone", "Lian Fox's phone"},
		{"Mira starts recording on her camera.", "Mira's camera", "Mira's camera"},
		{"Ren taps on his holographic pad and presents it to Mira.", "Ren's holographic pad", "Ren's holographic pad"},
		{"Mira Lee swipes on her own tablet.", "Mira Lee's tablet", "Mira Lee's tablet"},
		{"Mira presses her thumb to the biometric seal on her wrist terminal.", "Mira's wrist terminal", "Mira's wrist terminal"},
		{"Ren presses his finger against the fingerprint reader on his phone.", "Ren's phone", "Ren's phone"},
		{"Mira presses her thumb to the biometric seal on his wrist terminal.", "Mira's wrist terminal", ""},
		{"Mira taps on the holographic pad.", "Mira's holographic pad", ""},
		{"Mira taps on her holographic pad cover.", "Mira's holographic pad", ""},
		{"Mira taps on her wrist terminal charger.", "Mira's wrist terminal", ""},
		{"Mira taps on her pad.", "Mira's pad", ""},
		{"Mira taps on her phone borrowed from Ren.", "Mira's phone", ""},
		{"If Mira taps on her holographic pad, Ren will leave.", "Mira's holographic pad", ""},
		{"Mira tells Ren to tap on her holographic pad.", "Mira's holographic pad", ""},
		{"**JO**\n\nMira taps on her holographic pad.", "Mira's holographic pad", ""},
		{"Mira starts recording video on her wrist terminal case.", "Mira's wrist terminal", ""},
		{"Mira checks her wrist terminal case.", "Mira's wrist terminal", ""},
		{"Mira's wrist terminal case is missing a clasp.", "Mira's wrist terminal", ""},
		{"Mira's wrist terminal case is red.", "Mira's wrist terminal", ""},
		{"Mira starts recording video on her badge.", "Mira's badge", ""},
		{"Lian asks Mira to start recording on her phone.", "Mira's phone", ""},
		{"Mira imagines recording audio with her phone.", "Mira's phone", ""},
		{"If Mira starts recording video on her phone, Jo will leave.", "Mira's phone", ""},
		{"**JO**\n\nMira starts recording video on her phone.", "Mira's phone", ""},
		{"A scratched holographic family frame slips from his fingers.", "Lian's holographic family frame", "scratched holographic family frame"},
		{"A picture frame slips off the counter.", "Mira's picture frame", "picture frame"},
		{"Mira steps toward Lian and retrieves his phone.", "Mira's phone", ""},
		{"Mira thinks of taking her own phone.", "Mira's phone", ""},
		{"Mira watches Lian turn and quickly retrieve her own phone.", "Mira's phone", ""},
		{"Mira (25, a visitor) rushes forward and retrieves her own phone case.", "Mira's phone", ""},
		{"If Mira thrusts her phone forward, she will drop it.", "Mira's phone", ""},
		{"Mira never thrusts her wrist terminal forward.", "Mira's wrist terminal", ""},
		{"Mira pictures a photo frame slipping from his fingers.", "Mira's photo frame", ""},
		{"If a picture frame slips, Mira will catch it.", "Mira's picture frame", ""},
		{"A child holding a picture frame slips.", "child's picture frame", ""},
		{"**JO**\n\nMira thrusts her phone forward.", "Mira's phone", ""},
	} {
		t.Run(tc.line, func(t *testing.T) {
			body := "## EPISODE 2\n### INT. ROOM - DAY\n" + tc.line
			var got []string
			for _, cue := range domain.ScreenplayAssetCues(body) {
				if cue.Kind != "prop" {
					continue
				}
				got = append(got, cue.Name)
				require.Contains(t, tc.line, cue.Quote)
				require.NotEmpty(t, domain.ScreenplayAssetEvidence(body, body, "prop", cue.Name))
			}
			if tc.want == "" {
				require.Empty(t, got)
			} else {
				require.Equal(t, []string{tc.want}, got)
			}
			proof := domain.ScreenplayAssetEvidence(body, body, "prop", tc.owner)
			if tc.want != "" && strings.EqualFold(tc.want, tc.owner) {
				require.Equal(t, tc.line, proof)
			} else {
				require.Empty(t, proof)
			}
		})
	}
}

func TestPersonalActionNeedsOneActorAndOneSpecificProp(t *testing.T) {
	person := domain.SceneSubject{ID: uuid.New(), VersionID: uuid.New(), Kind: "character", Name: "Mira Lee"}
	device := domain.SceneSubject{ID: uuid.New(), VersionID: uuid.New(), Kind: "prop", Name: "Mira Lee’s wrist terminal"}
	others := []domain.SceneSubject{
		{ID: uuid.New(), VersionID: uuid.New(), Kind: "character", Name: "Kai"},
		{ID: uuid.New(), VersionID: uuid.New(), Kind: "prop", Name: "Kai's wrist terminal"},
	}
	idx, err := domain.IndexSubjects(append(others, person, device))
	require.NoError(t, err)
	for _, tc := range []struct{ text, relation string }{
		{"Mira (60s, an elderly visitor) rushes forward and quickly retrieves her own wrist terminal.", "holds"},
		{"Mira Lee thrusts her wrist terminal in Kai's face.", "holds"},
		{"Mira raises her wrist terminal.", "holds"},
		{"Mira checks her own wrist terminal.", "uses"},
		{"Mira presses her thumb to the biometric seal on her wrist terminal.", "uses"},
		{"Mira taps on her wrist terminal and presents it to Kai.", "uses"},
		{"Mira presses her thumb to the biometric seal on his wrist terminal.", ""},
		{"Mira taps on her wrist terminal case.", ""},
		{"Mira taps on her wrist terminal if Kai returns.", ""},
		{"Mira and Kai tap on their wrist terminal.", ""},
		{"A door opens. Mira Lee speaks into her wrist terminal.", "uses"},
		{"Mira starts RECORDING VIDEO on her wrist terminal.", "uses"},
		{"Mira Lee records audio with her own wrist terminal.", "uses"},
		{"A bell rings. Mira Lee begins filming on her wrist terminal.", "uses"},
		{"Kai borrows the terminal. Mira starts recording video on her wrist terminal.", "uses"},
		{"Mira starts recording video on her wrist terminal case.", ""},
		{"Mira starts recording video on the wrist terminal.", ""},
		{"Mira pretends to record audio on her wrist terminal.", ""},
		{"If Mira starts recording on her wrist terminal, Kai leaves.", ""},
		{"Mira glances at her wrist terminal.", ""},
		{"Mira Lee checks her wrist terminal case.", ""},
		{"Mira Lee checks her wrist terminal if the alert sounds.", ""},
		{"Mira Lee speaks into her wrist terminal?", ""},
		{"Kai says Mira Lee checks her wrist terminal.", ""},
		{"Mira Lee and Kai check their wrist terminal.", ""},
		{"Mira Lee taps the wrist terminal.", ""},
		{"Mira Lee taps her phone.", ""},
		{"She retrieves her own wrist terminal.", ""},
		{"Mira Lee's wrist terminal buzzes.", ""},
		{"Mira Lee never checks her wrist terminal.", ""},
	} {
		line := domain.SceneLine{Key: uuid.New(), Type: "action", Text: tc.text}
		facts := idx.Suggestions([]domain.SceneLine{line}, domain.SceneDecision{})
		if tc.relation == "" {
			require.Empty(t, facts, tc.text)
			continue
		}
		require.Len(t, facts, 1, tc.text)
		f := facts[0]
		require.Equal(t, person.ID, f.SubjectID)
		require.Equal(t, &device.ID, f.ObjectID)
		require.Equal(t, tc.relation, f.Relation)
		require.Len(t, f.Quotes, 1)
		require.True(t, line.CheckQuote(f.Quotes[0]))
		require.Empty(t, idx.Suggestions([]domain.SceneLine{line}, domain.SceneDecision{Reviewed: []uuid.UUID{line.Key}}))
	}
	line := domain.SceneLine{Key: uuid.New(), Type: "action", Text: "Mira checks her wrist terminal."}
	for _, extra := range []domain.SceneSubject{
		{ID: uuid.New(), VersionID: uuid.New(), Kind: "character", Name: "Mira Jones"},
		{ID: uuid.New(), VersionID: uuid.New(), Kind: "character", Name: "Mira"},
		{ID: uuid.New(), VersionID: uuid.New(), Kind: "prop", Name: "Mira's wrist terminal"},
	} {
		idx, err := domain.IndexSubjects([]domain.SceneSubject{person, device, extra})
		require.NoError(t, err)
		require.Empty(t, idx.Suggestions([]domain.SceneLine{line}, domain.SceneDecision{}), extra.Name)
	}
}

func TestHeldPropUsesAnAdjacentDialogueCueAndItsOwnSourcePart(t *testing.T) {
	actor, prop := uuid.New(), uuid.New()
	people := []domain.SceneSubject{
		{ID: actor, VersionID: uuid.New(), Kind: "character", Name: "MIRA LEE"},
		{ID: uuid.New(), VersionID: uuid.New(), Kind: "character", Name: "Guard 1"},
		{ID: prop, VersionID: uuid.New(), Kind: "prop", Name: "glass portrait frame"},
	}
	idx, err := domain.IndexSubjects(people)
	require.NoError(t, err)
	body := "## EPISODE 8\n### EXT. STATION – DAY\n**MIRA**\n\nPlease!\n**GUARD 1**\n\nGo!\nSprawled on the cold ground, Mira weakly pulls out a GLASS PORTRAIT FRAME. 🎬"
	head := domain.Episode{ID: uuid.New(), SeqNo: 8, End: len([]rune(body))}
	lines, err := domain.EpisodeLines(head, body)
	require.NoError(t, err)
	choices := make([]domain.LineChoice, len(lines))
	ep := app.ReviewEpisode{Head: head}
	for i, line := range lines {
		choices[i] = domain.LineChoice{Key: line.Key, Type: line.Suggested}
		ep.Raw = append(ep.Raw, app.StoryLine{Line: domain.CandidateLine(line), Part: i + 1})
	}
	doc, err := domain.ClassifyEpisode(head, lines, choices)
	require.NoError(t, err)
	require.Len(t, doc.Scenes, 1)
	book := app.ReviewBook{VersionID: uuid.New(), Revision: "v1", Index: idx, Subjects: people, Episodes: []app.ReviewEpisode{ep}}
	for _, structured := range []bool{false, true} {
		if structured {
			s := &domain.EpisodeStructure{ID: uuid.New(), Document: doc}
			book.Episodes[0].Structure = s
			sheet, e := book.Sheet(s.ID, doc.Scenes[0].Key)
			require.NoError(t, e)
			require.NotEmpty(t, sheet.Suggestions)
		}
		page, e := book.Page(app.OccurrenceQuery{Timeline: true, Relation: "holds"})
		require.NoError(t, e)
		require.Len(t, page.Items, 1)
		got := page.Items[0]
		require.True(t, got.Automatic)
		require.Equal(t, actor, got.Subject.ID)
		require.Equal(t, prop, got.Object.ID)
		require.Len(t, got.Evidence, 2)
		require.Contains(t, got.Evidence[0].Quote.Text, "Mira weakly pulls out a GLASS PORTRAIT FRAME")
		require.Equal(t, "speaker", got.Evidence[1].Quote.Field)
		require.Equal(t, "MIRA", got.Evidence[1].Quote.Text)
		for i, q := range got.Evidence {
			require.Contains(t, string([]rune(body)[q.SourceStart:q.SourceEnd]), q.Quote.Text)
			if structured {
				require.Equal(t, "script_line", q.Kind)
			} else {
				require.Equal(t, "episode_passage", q.Kind)
				require.Equal(t, len(lines)-2*i, q.Part)
			}
		}
		confirmed, e := book.Page(app.OccurrenceQuery{Relation: "holds"})
		require.NoError(t, e)
		require.Empty(t, confirmed.Items)
	}
}

func TestDialogueAnchorNeverExpandsTheAliasIndex(t *testing.T) {
	a, b := uuid.New(), uuid.New()
	names := []domain.SceneSubject{
		{ID: a, VersionID: uuid.New(), Kind: "character", Name: "Mira Lee"},
		{ID: b, VersionID: uuid.New(), Kind: "character", Name: "Jo"},
		{ID: uuid.New(), VersionID: uuid.New(), Kind: "prop", Name: "glass mirror"},
		{ID: uuid.New(), VersionID: uuid.New(), Kind: "prop", Name: "wrist terminal"},
		{ID: uuid.New(), VersionID: uuid.New(), Kind: "prop", Name: "Jo's phone"},
		{ID: uuid.New(), VersionID: uuid.New(), Kind: "prop", Name: "her new mirror"},
	}
	idx, err := domain.IndexSubjects(names)
	require.NoError(t, err)
	cue := domain.SceneLine{Key: uuid.New(), Type: "dialogue", Speaker: "MIRA", Text: "Wait."}
	turn := domain.SceneLine{Key: uuid.New(), Type: "dialogue", Speaker: "JO", Text: "Go."}
	action := domain.SceneLine{Key: uuid.New(), Type: "action", Text: "Mira pulls out a glass mirror."}
	check := func(i domain.SubjectIndex, ls ...domain.SceneLine) int {
		n := 0
		for _, x := range i.Suggestions(ls, domain.SceneDecision{}) {
			if x.ObjectID != nil {
				require.Equal(t, "holds", x.Relation)
				require.Equal(t, a, x.SubjectID)
				n++
			}
		}
		return n
	}
	require.Equal(t, 1, check(idx, cue, action))
	require.Equal(t, 1, check(idx, cue, turn, action))
	require.Equal(t, 0, check(idx, action))
	require.Equal(t, 0, check(idx, cue, turn, turn, action))
	for _, mid := range []domain.SceneLine{
		{Key: uuid.New(), Type: "heading", Text: "INT. HOTEL – DAY"},
		{Key: uuid.New(), Type: "action", Text: "BEGIN FLASHBACK"},
		{Key: uuid.New(), Type: "action", Text: "The door closes."},
	} {
		require.Zero(t, check(idx, cue, mid, action))
	}
	for _, v := range []domain.SceneLine{
		{Key: uuid.New(), Type: "voiceover", Speaker: "MIRA", Text: "Hello."},
		{Key: uuid.New(), Type: "dialogue", Speaker: "MIRA (V.O.)", Text: "Hello."},
		{Key: uuid.New(), Type: "dialogue", Speaker: "MIRA", Text: "Hello.", BoundID: &b},
	} {
		require.Zero(t, check(idx, v, action))
	}
	for _, txt := range []string{
		"If Mira holds a glass mirror, run.", "Mira never holds a glass mirror.", "Mira holds a glass mirror?",
		"Mira holds a glass mirror stand.", "Mira holds a wrist terminal.", "Mira holds Jo's phone.",
		"Jo says Mira holds a glass mirror.", "Mira holds a glass mirror, if the phone rings.",
		"Mira might pull out a glass mirror.", "Crouching beside Jo, Mira pulls out a glass mirror.",
		"Mira holds her new mirror.", "Mira uses a glass mirror.", "Jo leaves. Mira holds a glass mirror.",
	} {
		candidate := action
		candidate.Text = txt
		require.Zero(t, check(idx, cue, candidate), txt)
	}
	ambiguous, err := domain.IndexSubjects(append(names, domain.SceneSubject{ID: uuid.New(), VersionID: uuid.New(), Kind: "character", Name: "Mira Park"}))
	require.NoError(t, err)
	require.Zero(t, check(ambiguous, cue, action))
	twin, err := domain.IndexSubjects(append(names, domain.SceneSubject{ID: uuid.New(), VersionID: uuid.New(), Kind: "prop", Name: "glass mirror"}))
	require.NoError(t, err)
	require.Zero(t, check(twin, cue, action))
	for _, x := range idx.Suggestions([]domain.SceneLine{cue, action}, domain.SceneDecision{Reviewed: []uuid.UUID{cue.Key}}) {
		require.Nil(t, x.ObjectID)
	}
	known := action
	known.Text = "Kneeling on the floor, Mira Lee carefully picks up the glass mirror."
	require.Equal(t, 1, check(idx, known))
	known.Text = "Subject to a deal, Mira Lee carefully picks up the glass mirror."
	require.Zero(t, check(idx, known))
}

func TestScreenplayVehicleOwnerConflict(t *testing.T) {
	const first = "## EPISODE 1\n### INT. JO FOX'S ELECTRIC CAR – DAY\n"
	const second = "## EPISODE 2\n### I/E. MAIN ROAD / MAE’S ELECTRIC CAR – NIGHT\n"
	for _, tc := range []struct {
		book, name string
		conflict   bool
	}{
		{first + second, "electric car", true},
		{second + first, "THE ELECTRIC CAR", true},
		{first + second, "a car", true},
		{first + second, "Jo Fox’s electric car", false},
		{first + second, "green electric car", false},
		{first + second, "electric car keys", false},
		{first + first, "electric car", false},
		{first + "INT. MAE'S ELECTRIC CAR SHOWROOM – DAY", "electric car", false},
		{first + "EXT. MAE'S ELECTRIC CAR – DAY", "electric car", false},
		{first + "She remembers MAE'S ELECTRIC CAR.", "electric car", false},
		{first + "JO FOX (23) runs.\nINT. JO’S ELECTRIC CAR – NIGHT", "electric car", false},
		{"INT. ARI'S VAN — DAY\nINT. MAE'S VAN — NIGHT", "van", true},
	} {
		require.Equal(t, tc.conflict, domain.ScreenplayVehicleOwnerConflict(tc.book, tc.name), "%s in %s", tc.name, tc.book)
	}
}

func TestSharedFirstNameDoesNotIdentifyVehicleOwner(t *testing.T) {
	const intro = "MIRA FOX (27) waits.\nMIRA LEE (29) runs.\n"
	const body = "## EPISODE 4\nINT. MIRA'S ELECTRIC CAR – DAY\nINT. MIRA LEE'S VAN – NIGHT\n"
	require.Empty(t, domain.ScreenplayAssetEvidence(intro+body, body, "prop", "MIRA'S ELECTRIC CAR"))
	require.NotEmpty(t, domain.ScreenplayAssetEvidence(intro+body, body, "location", "MIRA'S ELECTRIC CAR"))
	require.NotEmpty(t, domain.ScreenplayAssetEvidence(intro+body, body, "prop", "MIRA LEE'S VAN"))
}

func TestEnglishHandoverSuggestions(t *testing.T) {
	from, to, observer := uuid.New(), uuid.New(), uuid.New()
	pass, pen := uuid.New(), uuid.New()
	subjects := []domain.SceneSubject{
		{ID: from, VersionID: uuid.New(), Kind: "character", Name: "Morgan"},
		{ID: to, VersionID: uuid.New(), Kind: "character", Name: "Dana Fox"},
		{ID: observer, VersionID: uuid.New(), Kind: "character", Name: "Logan"},
		{ID: pass, VersionID: uuid.New(), Kind: "prop", Name: "red ticket"},
		{ID: pen, VersionID: uuid.New(), Kind: "prop", Name: "blue ink pen"},
		{ID: uuid.New(), VersionID: uuid.New(), Kind: "prop", Name: "ink pen"},
		{ID: uuid.New(), VersionID: uuid.New(), Kind: "prop", Name: "wrist terminal"},
	}
	idx, err := domain.IndexSubjects(subjects)
	require.NoError(t, err)
	before := domain.SceneLine{Key: uuid.New(), Type: "action", Text: "BEGIN FLASHBACK"}
	for _, tc := range []struct {
		text  string
		items []uuid.UUID
	}{
		{"Morgan hands the red ticket to Dana Fox.", []uuid.UUID{pass}},
		{"Morgan hands over the red ticket and a blue ink pen to Dana Fox.", []uuid.UUID{pass, pen}},
		{"Morgan looks at Logan and hands a red ticket to Dana.", []uuid.UUID{pass}},
		{"Morgan glares at Logan with icy contempt and hands a red ticket to Dana.", []uuid.UUID{pass}},
		{"MORGAN hands DANA FOX the red ticket and a blue ink pen as she walks on.", []uuid.UUID{pass, pen}},
		{"Morgan hands Dana the blue ink pen.", []uuid.UUID{pen}},
	} {
		line := domain.SceneLine{Key: uuid.New(), Type: "action", Text: "灯灭了。 " + tc.text + " Rain falls."}
		facts := idx.Suggestions([]domain.SceneLine{before, line}, domain.SceneDecision{})
		expected := map[uuid.UUID][]string{}
		for _, id := range tc.items {
			expected[id] = []string{"hands_over", "holds"}
		}
		actual := map[uuid.UUID][]string{}
		for _, fact := range facts {
			if fact.ObjectID == nil {
				continue
			}
			require.Equal(t, "flashback", fact.Narrative)
			require.Equal(t, "positive", fact.Polarity)
			require.Equal(t, map[string]uuid.UUID{"hands_over": from, "holds": to}[fact.Relation], fact.SubjectID)
			require.Len(t, fact.Quotes, 1)
			require.True(t, line.CheckQuote(fact.Quotes[0]))
			require.Equal(t, tc.text, strings.TrimSpace(fact.Quotes[0].Text))
			actual[*fact.ObjectID] = append(actual[*fact.ObjectID], fact.Relation)
		}
		require.Equal(t, expected, actual, tc.text)
		require.Empty(t, idx.Suggestions([]domain.SceneLine{before, line}, domain.SceneDecision{Reviewed: []uuid.UUID{line.Key}}))
		require.Empty(t, idx.Suggestions([]domain.SceneLine{before, line}, domain.SceneDecision{Facts: facts}))
	}
	for _, text := range []string{
		"Morgan shows Dana the red ticket.", "Morgan presents the red ticket to Dana.",
		"Morgan hands Dana the red ticket?", "Morgan hands Dana the red ticket if he agrees.",
		"Morgan never hands Dana the red ticket.", "Morgan plans to hand Dana the red ticket.",
		"Logan claims Morgan hands Dana the red ticket.", "She hands Dana the red ticket.",
		"Morgan hands her the red ticket.", "Morgan hands Morgan the red ticket.",
		"Morgan and Logan hands Dana the red ticket.", "Morgan looks at Logan and Dana hands her the red ticket.",
		"Morgan hands the red ticket to Dana or Logan.", "Morgan hands Dana the red ticket holder.",
		"Morgan hands Dana the red ticket and a missing badge.", "Morgan hands Dana the wrist terminal.",
		"Morgan hands Dana the red ticket and a scarf.", "Morgan hands the red ticket to Dana's assistant.",
		"Morgan hands the red ticket to Dana but she refuses.", "Morgan hands it to Dana.",
		"Morgan hands Dana the red ticket as she pushes it away.",
		"Morgan hands Dana (V.O.) the red ticket.", "Morgan hands over Dana the red ticket.",
		"“Morgan hands Dana the red ticket.”",
	} {
		line := domain.SceneLine{Key: uuid.New(), Type: "action", Text: text}
		for _, fact := range idx.Suggestions([]domain.SceneLine{line}, domain.SceneDecision{}) {
			require.Nil(t, fact.ObjectID, text)
		}
	}
	for _, kind := range []string{"dialogue", "voiceover", "heading"} {
		line := domain.SceneLine{Key: uuid.New(), Type: kind, Text: "Morgan hands Dana the red ticket."}
		for _, fact := range idx.Suggestions([]domain.SceneLine{line}, domain.SceneDecision{}) {
			require.Nil(t, fact.ObjectID, kind)
		}
	}
	for _, other := range []domain.SceneSubject{
		{ID: uuid.New(), VersionID: uuid.New(), Kind: "character", Name: "Dana Lee"},
		{ID: uuid.New(), VersionID: uuid.New(), Kind: "character", Name: "Morgan Green"},
		{ID: uuid.New(), VersionID: uuid.New(), Kind: "prop", Name: "red ticket"},
	} {
		colliding, err := domain.IndexSubjects(append(subjects, other))
		require.NoError(t, err)
		line := domain.SceneLine{Key: uuid.New(), Type: "action", Text: "Morgan hands Dana the red ticket."}
		for _, fact := range colliding.Suggestions([]domain.SceneLine{line}, domain.SceneDecision{}) {
			require.Nil(t, fact.ObjectID, other.Name)
		}
	}
}
