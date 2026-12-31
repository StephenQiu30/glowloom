package script_test

import (
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
)

func TestScreenplayLookCuesBindTheWearerAndEpisode(t *testing.T) {
	a := "## EPISODE 1\n### INT. STUDIO – DAY\nLEO PARK (35, producer) kneels before MAE LU (32, director), who stands still, sunglasses on, high heels.\nMAE LU, eight months pregnant and dressed simply, walks out.\nLEO PARK stands before a mirror. CLOSE ON: Designer space-suit and belt. Gold watch.\n**MAE**\n\nLeo wears a red dress.\n"
	b := "## EPISODE 2\nMAE steps out of the room in a silk bathrobe, smiling. LEO, also clad in a bathrobe, scowls.\nLeo lifts Mae's protective suit sleeve.\nMina waves at Leo in a tuxedo. Mina's friend wears a coat. Mina never wears a dress. Mina's mother holds a jacket.\n"
	body := a + b
	episodes := []domain.Episode{{ID: uuid.New(), End: len([]rune(a)), SeqNo: 1}, {ID: uuid.New(), Start: len([]rune(a)), End: len([]rune(body)), SeqNo: 2}}
	for name, want := range map[string][]string{
		"Mae Lu":   {"sunglasses on, high heels", "dressed simply", "silk bathrobe", "protective suit"},
		"MAE":      {"sunglasses on, high heels", "dressed simply", "silk bathrobe", "protective suit"},
		"Leo Park": {"Designer space-suit and belt. Gold watch", "bathrobe"},
		"Mina":     nil,
		"MAE PARK": nil,
	} {
		got, err := domain.ScreenplayLookCues(body, episodes, name)
		require.NoError(t, err)
		var labels []string
		for _, c := range got {
			labels = append(labels, c.Name)
			require.Contains(t, body, c.Quote)
			if strings.Contains(a, c.Quote) {
				require.Equal(t, episodes[0].ID, c.EpisodeID)
			} else {
				require.Equal(t, episodes[1].ID, c.EpisodeID)
			}
		}
		require.Equal(t, want, labels, name)
	}
}

func TestScreenplayLookCuesRejectAmbiguousOrSpokenCostumes(t *testing.T) {
	text := "第1集\n内景：客厅\n阿青身穿白衬衫，扶着阿云。\n阿云：阿青身穿红裙。\nMIA LEE (20) smiles. MIA SUN (31) waves. Mia wears a blue jacket.\n**MIA**\n\nMia wears a red jacket.\nMia is not wearing a hat. Mia hands a new suit to Lee.\n"
	ep := domain.Episode{ID: uuid.New(), SeqNo: 1, End: len([]rune(text))}
	for _, name := range []string{"阿云", "Mia", "Mia Lee", "Mia Sun", "Lee"} {
		got, err := domain.ScreenplayLookCues(text, []domain.Episode{ep}, name)
		require.NoError(t, err)
		require.Empty(t, got, name)
	}
	got, err := domain.ScreenplayLookCues(text, []domain.Episode{ep}, "阿青")
	require.NoError(t, err)
	require.Len(t, got, 1)
	require.Equal(t, "白衬衫", got[0].Name)
	ep.End++
	_, err = domain.ScreenplayLookCues(text, []domain.Episode{ep}, "阿青")
	require.ErrorIs(t, err, domain.ErrInvalidSpan)
}
