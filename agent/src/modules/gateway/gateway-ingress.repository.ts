import {executionPaths} from '@/modules/gateway/gateway-admission.service.js';
import {z} from 'zod';
import type {Prisma, PrismaClient} from '@/generated/prisma/client.js';

// An old or malformed JSON column must never turn a trace into a raw record dump.
const persistedDecision = z.object({
  attemptNo: z.int().min(1).max(2),
  observedAt: z.iso.datetime(),
  instance: z.uuid().optional(),
  order: z.array(z.uuid()).max(32),
  entries: z
    .array(
      z.object({
        member: z.uuid(),
        priority: z.int().min(0).max(10000),
        group: z.string().regex(/^[0-9a-f]{16}$/),
        freeSlots: z.int().nullable(),
        remainingRequests: z.int().nullable(),
        capacity: z.number().nonnegative(),
        share: z.number().nonnegative().max(1),
        status: z.enum(['eligible', 'excluded', 'selected', 'standby']),
        binding: z.enum([
          'slots',
          'rpm',
          'tokens',
          'budget',
          'health',
          'quota_unavailable',
          'cooldown',
          'already_tried',
          'capacity_changed',
          'circuit_open',
        ]),
      }),
    )
    .max(32),
});

function safeDecisions(stored: unknown) {
  const parsed = z.array(persistedDecision).max(2).safeParse(stored);
  return parsed.success ? parsed.data : [];
}

// Access to technical records only. Claims in the request body are never
// used to assign business ownership to an ingress.
export class GatewayIngressRepository {
  constructor(private readonly db: PrismaClient) {}

  // Check the actual database session, including inherited privileges,
  // before the public listener is started.
  async assertRestrictedRole() {
    const [row] = await this.db.$queryRaw<{allowed: boolean}[]>`
      SELECT allowed FROM agent.gateway_runtime_access
    `;
    if (!row?.allowed)
      throw new Error('Gateway requires isolated database permissions');
  }

  async record(data: Prisma.GatewayIngressCreateInput) {
    await this.db.gatewayIngress.create({data});
  }

  async finish(id: string, httpStatus: number, requestId?: string) {
    await this.db.gatewayIngress.updateMany({
      where: {id, finishedAt: null},
      data: {
        httpStatus,
        finishedAt: new Date(),
        ...(requestId ? {clientRequestId: requestId} : {}),
      },
    });
  }

  async inspect(requestID?: string) {
    const now = new Date();
    const since = new Date(now.getTime() - 300_000);
    // An entrance ID exists even for a rejected arrival. Never imply
    // that two arrivals which replay one order caused two dispatches.
    const arrival = requestID
      ? await this.db.gatewayIngress.findUnique({
          where: {id: requestID},
          select: {id: true, clientRequestId: true},
        })
      : null;
    const correlated = arrival ? arrival.clientRequestId : requestID;
    const dispatch = correlated
      ? await this.db.gatewayDispatch.findUnique({
          where: {id: correlated},
          select: {id: true, requestId: true},
        })
      : null;
    // Do not let console refreshes appear as inference or supplier failures.
    const where: Prisma.GatewayIngressWhereInput = {
      operation: {
        notIn: [
          '/internal/gateway/v2/diagnostics',
          '/internal/gateway/v2/preview',
          '/internal/gateway/v2/execution-limit',
        ],
      },
      ...(arrival
        ? {id: arrival.id}
        : requestID
          ? {
              clientRequestId: {
                in: [...new Set([requestID, dispatch?.requestId ?? requestID])],
              },
            }
          : {createdAt: {gte: since, lte: now}}),
    };
    const selected: Prisma.GatewayDispatchWhereInput = dispatch
      ? {id: dispatch.id}
      : correlated
        ? {
            OR: [
              {requestId: correlated},
              {freezeId: correlated},
              {id: correlated},
            ],
          }
        : arrival
          ? {id: {in: []}}
          : {};
    const [counts, recent, dispatches, pending, admittedMinute] =
      await this.db.$transaction([
        this.db.gatewayIngress.groupBy({
          by: ['callerService', 'operation', 'outcome', 'httpStatus'],
          where,
          _count: {_all: true},
        }),
        this.db.gatewayIngress.findMany({
          where,
          orderBy: [{createdAt: 'desc'}, {id: 'desc'}],
          take: 50,
          select: {
            id: true,
            clientRequestId: true,
            instance: true,
            applicationId: true,
            effectiveRpm: true,
            trafficClass: true,
            retryAfterSeconds: true,
            integrationId: true,
            callerService: true,
            operation: true,
            outcome: true,
            httpStatus: true,
            traceId: true,
            createdAt: true,
            finishedAt: true,
          },
        }),
        this.db.gatewayDispatch.findMany({
          where: requestID ? selected : {updatedAt: {gte: since}},
          orderBy: [{updatedAt: 'desc'}, {id: 'desc'}],
          take: requestID ? 2 : 20,
          select: {
            id: true,
            requestId: true,
            freezeId: true,
            status: true,
            protocol: true,
            settlementStatus: true,
            createdAt: true,
            updatedAt: true,
            completedAt: true,
            strategy: true,
            routingDecision: !!requestID,
            attempts: {
              orderBy: {attemptNo: 'asc'},
              take: 5,
              select: {
                id: true,
                attemptNo: true,
                routeId: true,
                memberReleaseId: true,
                upstreamModelId: true,
                status: true,
                startedAt: true,
                firstContentMs: true,
                finishedAt: true,
              },
            },
          },
        }),
        this.db.gatewayDispatch.count({
          where: {
            ...selected,
            settlementStatus: 'pending',
            completedAt: {not: null},
          },
        }),
        this.db.gatewayIngress.count({
          where: {
            ...where,
            outcome: 'admitted',
            operation: {in: executionPaths},
            createdAt: {gte: new Date(now.getTime() - 60000), lte: now},
          },
        }),
      ]);
    return {
      admittedMinute,
      observedAt: now,
      since,
      counts: counts.map(({_count, ...row}) => ({...row, count: _count._all})),
      recent,
      pending,
      dispatches: dispatches.map(({routingDecision, ...row}) => ({
        ...row,
        decisions: safeDecisions(routingDecision),
      })),
    };
  }

  async ready() {
    await Promise.all([
      this.db.gatewayIngress.findFirst({select: {id: true}}),
      this.db.gatewayDispatch.findFirst({select: {snapshotHash: true}}),
      this.db.gatewayAttempt.findFirst({select: {leaseId: true}}),
    ]);
    return true;
  }
}
