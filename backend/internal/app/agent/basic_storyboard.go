package agent

import (
	"context"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	canvas "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
)

// Rebuild only the identity of a rule-based board. The actor's accepted canvas
// command is the durable receipt, independent from paid Agent runs.
func basicDelivery(actor, id uuid.UUID, scene app.EpisodeScene) (uuid.UUID, draftDelivery) {
	session := uuid.NewSHA1(actor, []byte("basic-board-v1:"+domain.ContentHash(scene.Source)))
	command := uuid.NewSHA1(session, []byte("three-shots"))
	d := draftDelivery{Source: &scene.Source, CommandID: command, CanvasID: id}
	title := []rune(scene.Title)
	for i, label := range []string{"全景", "中景", "特写"} {
		node := draftNodeID(command, i)
		shot := draftShotID(node)
		d.Nodes = append(d.Nodes, draftNodeReceipt{Kind: "shot", NodeID: node, ShotID: &shot, Position: i, Title: label + " · " + string(title[:min(len(title), 64)])})
	}
	return session, d
}

func (b *Boundary) reviewedDelivery(ctx context.Context, s domain.Scope, scene app.EpisodeScene, ref app.EpisodeDelivery) (draftDelivery, error) {
	if ref.RunID != uuid.Nil {
		return b.sceneDelivery(ctx, domain.Authority{Admission: domain.Admission{Scope: s, RootRunID: ref.RunID}}, *s.CanvasID, ref.CommandID)
	}
	_, d := basicDelivery(s.ActorID, *s.CanvasID, scene)
	if d.CommandID != ref.CommandID {
		return draftDelivery{}, domain.ErrConflict
	}
	return d, nil
}

func basicCards(d draftDelivery, excerpt string) []draftCard {
	var actions, dialogue []string
	for _, line := range strings.Split(excerpt, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || sceneHeading.MatchString(line) {
			continue
		}
		if strings.ContainsAny(line, "：:") {
			dialogue = append(dialogue, line)
		} else {
			actions = append(actions, line)
		}
	}
	detail := strings.Join(actions, "\n")
	if detail == "" {
		detail = d.Nodes[0].Title
	}
	speech := strings.Join(dialogue, "\n")
	if speech == "" {
		speech = "无"
	}
	cards := make([]draftCard, 3)
	for i, direction := range []string{"交代环境、人物站位和光线", "跟随人物动作，保持轴线一致", "聚焦关键动作或人物反应，停留收尾"} {
		framing, _, _ := strings.Cut(d.Nodes[i].Title, " · ")
		body := direction + "。\n景别：" + framing + "\n"
		switch i {
		case 0:
			body += d.Nodes[i].Title + "\n对白：无"
		case 1:
			body += detail + "\n对白：无"
		case 2:
			body += "对白：" + speech
		}
		cards[i] = draftCard{Kind: "shot", Title: d.Nodes[i].Title, Text: body}
	}
	return cards
}

// CreateEpisodeStoryboard writes one scene at a time, fencing the pinned source
// and the collaborative document in the same database transaction.
func (b *Boundary) CreateEpisodeStoryboard(ctx context.Context, s domain.Scope, id uuid.UUID, in app.StoryboardRequest) (app.EpisodeProduction, error) {
	var empty app.EpisodeProduction
	p, err := b.EpisodeProduction(ctx, s, id, nil)
	if err != nil {
		return empty, err
	}
	if in.Scene == nil || *in.Scene < 0 || *in.Scene >= len(p.Scenes) || in.Continuity == "" || p.Continuity != in.Continuity {
		return empty, domain.ErrConflict
	}
	scene := p.Scenes[*in.Scene]
	s.CanvasID = &p.CanvasID
	session, d := basicDelivery(s.ActorID, p.CanvasID, scene)
	for _, v := range scene.Deliveries {
		if v.CommandID == d.CommandID {
			return p, nil
		}
	}
	excerpt, err := b.scriptExcerpt(ctx, s, scene.Source)
	if err != nil {
		return empty, err
	}
	actor := app.Principal(s)
	store := canvasStore(b.db)
	state, err := store.LoadYjs(ctx, actor, p.CanvasID)
	if err != nil {
		return empty, businessError(err)
	}
	if state.Document.ProjectID != s.ProjectID || !state.Document.Permissions.Write {
		return empty, domain.ErrNotFound
	}
	if b.canvasRuntime == nil {
		return empty, domain.ErrUnavailable
	}
	prepared, err := canvas.NewYjsService(store, b.canvasRuntime).PrepareCommands(ctx, actor, p.CanvasID, canvas.YjsCommandInput{
		CommandID: d.CommandID, SessionID: session, ExpectedRevision: int64(state.Document.Revision), ExpectedCommitSeq: &state.CommitSeq, Operations: draftCardOperations(basicCards(d, excerpt), state.CommandDocument.Nodes, d.CommandID),
	})
	if err != nil {
		return empty, businessError(err)
	}
	err = b.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		receipt, e := canvas.NewYjsService(canvasStore(tx), b.canvasRuntime).CommitCommands(ctx, actor, prepared)
		if e != nil {
			return businessError(e)
		}
		if receipt.Status != canvas.YjsReceiptStatusAccepted {
			return domain.ErrConflict
		}
		_, e = episodeDefinitions(ctx, tx, s, scene.Source, true)
		return e
	})
	if err != nil {
		return empty, err
	}
	if b.canvasNotify != nil {
		b.canvasNotify(p.CanvasID)
	}
	return b.EpisodeProduction(ctx, s, id, nil)
}
