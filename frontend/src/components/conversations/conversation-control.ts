export function controlRevision(status: API.ControlStatus) {
  return (
    status.authorization_revision ??
    status.current_decision?.authorization_revision
  );
}

export function controlDeliverySettled(status?: string) {
  return status === "applied" || status === "superseded";
}

export type ControlCommand = API.DecisionInput & {
  request_id: string;
  expected_authorization_revision: number;
};

export function confirmsControlCommand(
  decision: API.Decision | undefined,
  route: API.getAgentControlStatusParams,
  command: ControlCommand,
) {
  return Boolean(
    decision?.decision_id &&
    decision.root_run_id === route.rid &&
    decision.session_id === route.sid &&
    decision.action === command.action &&
    decision.authorization_revision ===
      command.expected_authorization_revision + 1,
  );
}

export function sameControlIntent(
  decision: API.Decision | undefined,
  action: API.DecisionInput["action"],
  proposal: API.RunSnapshot["state"]["proposal"],
) {
  return (
    !!decision &&
    decision.action === action &&
    ((action !== "approve" && action !== "reject") ||
      (!!proposal &&
        decision.proposal_id === proposal.proposal_id &&
        decision.candidate_hash === proposal.candidate_hash))
  );
}

/** Go revisions order decisions. An application receipt settles one decision permanently. */
export function mergeConversationControl(
  previous: API.ControlStatus | null,
  next: API.ControlStatus,
): API.ControlStatus {
  if (!previous) return next;
  const before = controlRevision(previous) ?? 0;
  const after = controlRevision(next) ?? 0;
  const decision = previous.current_decision?.decision_id;
  const nextDecision = next.current_decision?.decision_id;
  const newest =
    after < before ||
    (decision && after === before && nextDecision !== decision)
      ? previous
      : next;
  if (!decision || nextDecision !== decision) return newest;
  const settled = controlDeliverySettled(previous.delivery_status)
    ? previous
    : controlDeliverySettled(next.delivery_status)
      ? next
      : null;
  if (
    settled &&
    newest !== settled &&
    (newest.delivery_status !== settled.delivery_status ||
      !newest.application_receipt)
  ) {
    if (after === before) return settled;
    return {
      ...newest,
      delivery_status: settled.delivery_status,
      application_receipt: settled.application_receipt,
    };
  }
  return newest;
}
