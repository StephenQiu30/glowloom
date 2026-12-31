"use client";

import { Typeset } from "@/components/ui/typeset";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { ImagePlus } from "lucide-react";
import { useOptionalSession } from "@/components/auth/session";
import { useSpace } from "@/components/spaces/space-context";
import {
  ThreadTaskContext,
  useThreadTaskReaders,
} from "@/components/generation/use-canvas-generation-task";
import { QuoteCostDetail } from "@/components/generation/quote-cost-detail";
import { isProjectID } from "@/components/projects/project";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

type Board = {
  projectID: string;
  canvasID: string;
  revision: string;
  synced: boolean;
};

type Offer = {
  projectID: string;
  canvasID: string;
  nodeID: string;
  revision: number;
  amount: number;
  detail?: Record<string, unknown>;
  openReview: (anchor: HTMLButtonElement) => void;
};

type Admission = Pick<Offer, "projectID" | "canvasID" | "nodeID"> & {
  operationID: string;
};

type Bridge = {
  offer?: Offer;
  board?: Board;
  admission?: Admission;
  notify: Dispatch<SetStateAction<Admission | undefined>>;
  publish: Dispatch<SetStateAction<Offer | undefined>>;
  observe: Dispatch<SetStateAction<Board | undefined>>;
};

const CanvasApprovalContext = createContext<Bridge | null>(null);

// One scope per signed-in workspace. Standalone canvases host their own panel.
// The document and the model never receive a callback that can authorize a job.
export function CanvasApprovalScope({ children }: { children: ReactNode }) {
  const parent = useContext(CanvasApprovalContext);
  const actorID = useOptionalSession()?.actor.id;
  const scopeID = useSpace().selected?.id;
  const readers = useThreadTaskReaders(
    actorID && scopeID ? `${actorID}/${scopeID}` : undefined,
  );
  const [offer, publish] = useState<Offer>();
  const [board, observe] = useState<Board>();
  const [admission, notify] = useState<Admission>();
  const bridge = useMemo(
    () => ({ offer, board, admission, notify, publish, observe }),
    [offer, board, admission],
  );
  if (parent) return children;
  return (
    <CanvasApprovalContext.Provider value={bridge}>
      <ThreadTaskContext.Provider value={readers}>
        {children}
      </ThreadTaskContext.Provider>
    </CanvasApprovalContext.Provider>
  );
}

// A successful decision only starts a workflow. Wait for the owner's completed
// operation receipt before asking the canvas to reload that node's binding.
export function readCanvasAdmission(
  projectID: string,
  session: API.SessionView | null | undefined,
  run: API.RunSnapshot | undefined,
) {
  const completed =
    run?.state.status === "completed"
      ? run.events?.findLast((e) => e.event_type === "run.completed")?.payload
      : undefined;
  const candidate =
    completed &&
    run?.events?.findLast((e) => e.event_type === "approval.required")?.payload
      .candidate;
  const operationID: unknown = completed?.operation_id;
  const nodeID: unknown = candidate?.node_id;
  const canvasID = session?.canvas_id;
  const matches =
    session?.project_id === projectID &&
    session.id === run?.session_id &&
    candidate?.canvas_id === canvasID &&
    candidate?.operation_id === operationID &&
    completed?.reservation_id === operationID &&
    isProjectID(completed?.decision_id);
  if (
    matches &&
    isProjectID(canvasID) &&
    isProjectID(nodeID) &&
    isProjectID(operationID)
  )
    return { projectID, canvasID, nodeID, operationID };
}

export function useCanvasOperationReceipt(
  projectID: string,
  session: API.SessionView | null | undefined,
  run: API.RunSnapshot | undefined,
) {
  const notify = useContext(CanvasApprovalContext)?.notify;
  const { canvasID, nodeID, operationID } =
    readCanvasAdmission(projectID, session, run) ?? {};
  useEffect(() => {
    if (!notify || !canvasID || !nodeID || !operationID) return;
    const admission = { projectID, canvasID, nodeID, operationID };
    notify(admission);
    return () =>
      notify((current) => (current === admission ? undefined : current));
  }, [notify, projectID, canvasID, nodeID, operationID]);
}

export function useCanvasAdmission(projectID: string, canvasID: string) {
  const admission = useContext(CanvasApprovalContext)?.admission;
  return admission?.projectID === projectID && admission.canvasID === canvasID
    ? admission
    : undefined;
}

export function readCanvasOffer(
  projectID: string,
  canvasID: string | undefined,
  proposal: API.ProposalView,
) {
  const candidate = proposal.candidate;
  const revision = proposal.canvas_revision;
  const amount = proposal.quote_micros;
  if (
    !isProjectID(projectID) ||
    !isProjectID(canvasID) ||
    candidate.canvas_id !== canvasID ||
    !isProjectID(candidate.node_id) ||
    !isProjectID(candidate.operation_id) ||
    candidate.batch_id !== undefined ||
    typeof revision !== "number" ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    candidate.canvas_revision !== revision ||
    typeof amount !== "number" ||
    !Number.isSafeInteger(amount) ||
    amount < 0 ||
    candidate.quote_micros !== amount
  )
    return;
  return {
    projectID,
    canvasID,
    nodeID: candidate.node_id as string,
    revision,
    amount,
    detail: candidate.quote_detail as Record<string, unknown> | undefined,
  };
}

function availability(
  offer: Pick<Offer, "revision">,
  board: Pick<Board, "synced" | "revision">,
) {
  if (!board.synced || !board.revision) return "等待画布同步";
  if (String(offer.revision) !== board.revision)
    return "画布已更新，请驳回后重新报价。";
}

// Only the latest visible, authorized conversation can place a review on its
// own board. A new proposal remounts this hook with a fresh candidate hash.
export function useCanvasQuoteReview(
  projectID: string,
  canvasID: string | undefined,
  proposal: API.ProposalView,
) {
  const bridge = useContext(CanvasApprovalContext);
  const publish = bridge?.publish;
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement | null>(null);
  const title = useRef<HTMLHeadingElement | null>(null);
  const offer = useMemo(
    () => readCanvasOffer(projectID, canvasID, proposal),
    [projectID, canvasID, proposal],
  );
  useEffect(() => {
    if (!publish || !offer) return;
    const link = {
      ...offer,
      openReview: (button: HTMLButtonElement) => {
        anchor.current = button;
        setOpen(true);
      },
    };
    publish(link);
    return () => publish((current) => (current === link ? undefined : current));
  }, [publish, offer]);
  const board = bridge?.board;
  const attached =
    !!offer && board?.projectID === projectID && board.canvasID === canvasID;
  return {
    notice: attached ? availability(offer, board) : undefined,
    display(card: ReactNode) {
      if (!attached || !open) return card;
      return (
        <Dialog open onOpenChange={setOpen}>
          <DialogContent
            className="sm:max-w-md"
            aria-describedby={undefined}
            data-canvas-shortcuts-ignore
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              title.current?.focus({ preventScroll: true });
            }}
            onCloseAutoFocus={(event) => {
              if (!anchor.current?.isConnected) return;
              event.preventDefault();
              anchor.current.focus({ preventScroll: true });
            }}
          >
            <DialogTitle
              ref={title}
              tabIndex={-1}
              className="pr-8 outline-none"
            >
              核对生图报价
            </DialogTitle>
            {card}
          </DialogContent>
        </Dialog>
      );
    },
  };
}

export function useCanvasQuoteNode({
  projectID,
  canvasID,
  revision,
  synced,
}: Board) {
  const bridge = useContext(CanvasApprovalContext);
  const observe = bridge?.observe;
  const offer = bridge?.offer;
  const attached =
    offer?.projectID === projectID && offer.canvasID === canvasID;
  useEffect(() => {
    if (!observe || !attached) return;
    const board = { projectID, canvasID, revision, synced };
    observe(board);
    return () =>
      observe((current) => (current === board ? undefined : current));
  }, [attached, observe, projectID, canvasID, revision, synced]);
  return attached ? offer : undefined;
}

export function CanvasQuoteNode({
  offer,
  revision,
  synced,
}: {
  offer: Offer;
  revision: string;
  synced: boolean;
}) {
  const notice = availability(offer, { revision, synced });
  return (
    <div
      data-canvas-shortcuts-ignore
      className="pointer-events-auto absolute inset-0 flex flex-col items-center justify-center gap-3 overflow-hidden rounded-[inherit] bg-card p-3 text-center text-card-foreground"
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <ImagePlus className="size-7 text-muted-foreground" aria-hidden />
      <div className="space-y-1" role="status">
        <Typeset variant="label">{notice ?? "等待确认生图"}</Typeset>
        {!notice && (
          <div className="text-xs text-muted-foreground">
            <QuoteCostDetail
              amount={offer.amount}
              detail={offer.detail}
              summaryOnly
            />
          </div>
        )}
      </div>
      <Button
        size="sm"
        type="button"
        onClick={(event) => offer.openReview(event.currentTarget)}
      >
        核对报价
      </Button>
    </div>
  );
}
