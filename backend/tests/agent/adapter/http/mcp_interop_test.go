package http_test

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	agenthttp "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/http"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
)

type interopOwner struct {
	app.BusinessStore
	receipt atomic.Pointer[domain.CallReceipt]
	reads   atomic.Int32
}

func (*interopOwner) CurrentAuthority(_ context.Context, run uuid.UUID) (domain.Authority, error) {
	return domain.Authority{Admission: domain.Admission{RootRunID: run, SubmissionID: uuid.NewSHA1(run, []byte("submission:initial")), Scope: domain.Scope{ActorID: run, OrgID: run, ScopeID: run, ProjectID: run}}}, nil
}
func (*interopOwner) RegisterGrant(_ context.Context, req domain.GrantRequest) (domain.Grant, error) {
	return domain.Grant{RootRunID: req.RootRunID, SubmissionID: req.SubmissionID}, nil
}
func (o *interopOwner) ReadCall(_ context.Context, run, segment uuid.UUID, call domain.CallIdentity) (domain.CallReceipt, error) {
	o.reads.Add(1)
	r := o.receipt.Load()
	if r == nil || r.RootRunID != run || r.SubmissionID != segment || call != r.Call {
		return domain.CallReceipt{}, domain.ErrInvalid
	}
	return *r, nil
}

// Requires the sibling Agent build. Each Node process reconstructs the same frozen step.
func TestBusinessMCPAgentInterop(t *testing.T) {
	if os.Getenv("GLOWLOOM_TEST_AGENT_MCP_INTEROP") != "1" {
		t.Skip("requires pnpm build in agent")
	}
	gin.SetMode(gin.TestMode)
	router := gin.New()
	ids := make(chan uuid.UUID, 2)
	var negotiated atomic.Int32
	router.Use(func(c *gin.Context) {
		if c.GetHeader("MCP-Protocol-Version") == "2025-11-25" {
			negotiated.Add(1)
		}
		c.Next()
	})
	caps := app.Capabilities{Tools: []app.Tool{{
		Descriptor: app.ToolDescriptor{Name: "script_save", Effect: "write", ContractVersion: "v1", Replay: "safe", Roles: []string{"scriptwriter"}},
		Execute: func(_ context.Context, _ domain.Scope, id uuid.UUID, args json.RawMessage) (domain.CallResult, error) {
			if string(args) != `{"title":"A"}` {
				t.Errorf("unexpected arguments %s", args)
			}
			select {
			case ids <- id:
			default:
				t.Error("unexpected extra call")
			}
			return domain.CallResult{Status: domain.CallStatusCompleted, Result: json.RawMessage(`{"saved":true}`)}, nil
		},
	}}}
	owner := &interopOwner{}
	agenthttp.NewBusinessHandler(owner, caps, strings.Repeat("c", 32)).WithAtomicTools(func(ctx context.Context, name string, in domain.CallInput) (domain.CallReceipt, error) {
		result, err := caps.Tools[0].Execute(ctx, in.Grant.Scope, uuid.MustParse(in.Call.CallID), in.Input)
		receipt := domain.CallReceipt{Kind: "tool", Name: name, ReceiptID: uuid.New(), RootRunID: in.Grant.RootRunID, SubmissionID: in.Grant.SubmissionID, Call: in.Call, CallResult: result}
		owner.receipt.CompareAndSwap(nil, &receipt)
		if owner.receipt.Load().Call != in.Call {
			return domain.CallReceipt{}, domain.ErrInvalid
		}
		return *owner.receipt.Load(), err
	}).Register(router)
	server := httptest.NewServer(router)
	defer server.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	run := uuid.NewString()
	for i := range 2 {
		cmd := exec.CommandContext(ctx, "node", "--input-type=module", "-e", `
 import {createBusinessMcpClient} from './dist/src/infrastructure/go-business/business-mcp.client.js';
 import {observeStepToolExecution} from './dist/src/modules/tool-calling/step-execution.service.js';
 const [businessOrigin,runId,mode]=process.argv.slice(1);
 const original=globalThis.fetch;
 globalThis.fetch=async (url,init)=>{
   const response=await original(url,init);
   if(mode==='drop' && String(init?.body).includes('tools/call')){
     await response.text();
     throw new TypeError('lost response after Go commit');
   }
   return response;
 };
 const writes=[];
 const client=createBusinessMcpClient({businessOrigin,businessToken:'c'.repeat(32)},
 {runId,actorId:runId,orgId:runId,scopeId:runId,projectId:runId});
 try {
 const step=observeStepToolExecution(await client.listTools(),{planId:'plan',version:1,stepId:'save',journal:async(op,id)=>{writes.push([op,id]);}});
 await step.tools.glowloom_script_save.execute({title:'A'});
 step.requireConfirmedWrites();
 if(writes.length!==2 || writes[0][1] || !writes[1][1]) throw new Error('missing confirmed receipt');
 } finally {await client.disconnect()}
 `, server.URL, run, []string{"drop", "normal"}[i])
		cmd.Dir = "../../../../../agent"
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("Agent MCP failed: %v %s", err, out)
		}
	}
	if owner.reads.Load() != 1 {
		t.Fatalf("expected one lookup for the lost response, got %d", owner.reads.Load())
	}
	if negotiated.Load() < 4 {
		t.Fatalf("expected negotiated MCP version for list and call in both processes, got %d requests", negotiated.Load())
	}
	if len(ids) != 2 {
		t.Fatalf("expected two HTTP calls, got %d", len(ids))
	}
	original, replay := <-ids, <-ids
	if original == uuid.Nil || original != replay {
		t.Fatal("lost operation identity across Agent restarts")
	}
}

// Exercise the actual structured MCP error, operation hash, Go read endpoint
// and TS draft validator across a response lost after the owner committed.
func TestBusinessMCPDraftReceiptInterop(t *testing.T) {
	if os.Getenv("GLOWLOOM_TEST_AGENT_MCP_INTEROP") != "1" {
		t.Skip("requires pnpm build in agent")
	}
	gin.SetMode(gin.TestMode)
	router := gin.New()
	owner := &interopOwner{}
	run, canvas := uuid.New(), uuid.New()
	var attempts atomic.Int32
	caps := app.Capabilities{Tools: []app.Tool{{Descriptor: app.ToolDescriptor{
		Name: "canvas_append_drafts", Effect: "write", ContractVersion: "v1", Replay: "safe",
	}}}}
	agenthttp.NewBusinessHandler(owner, caps, strings.Repeat("c", 32)).WithAtomicTools(func(_ context.Context, name string, in domain.CallInput) (domain.CallReceipt, error) {
		attempts.Add(1)
		var args struct{ Source json.RawMessage }
		if json.Unmarshal(in.Input, &args) != nil || len(args.Source) == 0 || in.Grant.RootRunID != run {
			return domain.CallReceipt{}, domain.ErrInvalid
		}
		payload, err := json.Marshal(map[string]any{
			"status": "written", "canvas_id": canvas, "content_revision": "2", "source": args.Source,
			"nodes": []any{map[string]any{"node_id": uuid.New(), "position": 0, "kind": "character", "title": "A & B"}},
		})
		if err != nil {
			return domain.CallReceipt{}, err
		}
		owner.receipt.Store(&domain.CallReceipt{Kind: "tool", Name: name, ReceiptID: uuid.New(), RootRunID: run, SubmissionID: in.Grant.SubmissionID, Call: in.Call, CallResult: domain.CallResult{Status: domain.CallStatusCompleted, Result: payload}})
		return domain.CallReceipt{}, context.DeadlineExceeded
	}).Register(router)
	server := httptest.NewServer(router)
	defer server.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "node", "--input-type=module", "-e", `
 import {createBusinessMcpClient} from './dist/src/infrastructure/go-business/business-mcp.client.js';
 import {readOperationReceipt} from './dist/src/infrastructure/go-business/operation-receipt.client.js';
 import {writeCanvasDrafts} from './dist/src/modules/delivery/canvas-drafts.helper.js';
 const [businessOrigin,runId,canvas]=process.argv.slice(1);
 const config={businessOrigin,businessToken:'c'.repeat(32)};
 const client=createBusinessMcpClient(config,{runId,actorId:runId,orgId:runId,scopeId:runId,projectId:runId});
 try {
   const pin={version_id:runId,source_id:runId,lineage_id:runId,start:4,end:55};
   const issues=[];
   const saved=await writeCanvasDrafts(await client.listTools(),runId,runId,
     [{kind:'character',title:'A & B',text:'示例 <正文>'}],new AbortController().signal,canvas,pin,undefined,
     reason=>issues.push(reason),(op,signal)=>readOperationReceipt(config,runId,op,signal));
   if(saved.status!=='written'||saved.content_revision!=='2'||issues.join()!=='agent_deadline_exceeded')throw new Error('draft recovery failed: '+issues.join());
 } finally {await client.disconnect()}
`, server.URL, run.String(), canvas.String())
	cmd.Dir = "../../../../../agent"
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("draft recovery: %v %s", err, out)
	}
	if attempts.Load() != 1 || owner.reads.Load() != 1 {
		t.Fatalf("draft writes=%d reads=%d", attempts.Load(), owner.reads.Load())
	}
}
