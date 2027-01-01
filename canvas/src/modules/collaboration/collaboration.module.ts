import {timingSafeEqual} from 'node:crypto';
import type {Server} from 'node:http';
import {Hocuspocus, type Connection} from '@hocuspocus/server';
import {
  Module,
  Inject,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import {HttpAdapterHost} from '@nestjs/core';
import {WebSocket, WebSocketServer} from 'ws';
import {ConfigService} from '../../config/config.service.js';

import {parseCanvasActivity} from '../../protocol/presence.js';

interface Session {
  room: string;
  port: string;
  cookie: string;
  origin: string;
  browser: WebSocket;
  commands?: WebSocket;
  awarenessId?: number;
  peer?: Connection;
  pending: string[];
  actorId?: string;
  clientId?: string;
}

@Module({})
export class CollaborationModule
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  constructor(
    @Inject(HttpAdapterHost) private readonly adapter: HttpAdapterHost,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}
  private readonly sockets = new WebSocketServer({
    noServer: true,
    maxPayload: (2 << 20) + 1024,
    perMessageDeflate: {
      serverNoContextTakeover: true,
      clientNoContextTakeover: true,
      threshold: 4096,
    },
  });
  private readonly rooms = new Hocuspocus<{session: Session}>({
    quiet: true,
    maxPendingDocuments: 1,
    timeout: 180000,
    onAuthenticate: async ({
      context: {session: context},
      documentName,
      token,
      connectionConfig,
    }) => {
      if (
        documentName !== context.room ||
        context.pending.length ||
        context.commands
      )
        throw new Error('Invalid room');
      connectionConfig.readOnly = true;
      await this.admit(context, token);
    },
    async connected({connection, context: {session: context}}) {
      context.peer = connection;
      for (const payload of context.pending) connection.sendStateless(payload);
      context.pending.length = 0;
    },
    async onStateless({payload, connection}) {
      const {session}: {session: Session} = connection.context;
      const commands = session.commands;
      if (
        !commands ||
        commands.readyState !== WebSocket.OPEN ||
        Buffer.byteLength(payload) > 2 << 20 ||
        commands.bufferedAmount > 4 << 20
      ) {
        session.browser.close(1008);
        return;
      }
      commands.send(payload);
    },
    async beforeHandleAwareness({
      states,
      removedClients,
      awareness,
      document,
      connection,
      context: scope,
    }) {
      const owned = connection && document.getClients(connection);
      for (const id of removedClients) {
        if (!owned?.has(id)) removedClients.delete(id);
      }
      const context = scope?.session;
      for (const [id, state] of states) {
        const sample = state.canvas as
          {cursor?: unknown; activity?: unknown} | undefined;
        const cursor = sample?.cursor as {x: number; y: number} | undefined;
        if (
          !context?.actorId ||
          (awareness.getStates().has(id) && !owned?.has(id)) ||
          (context.awarenessId !== undefined && context.awarenessId !== id) ||
          !context.clientId ||
          (cursor !== null &&
            cursor !== undefined &&
            !(
              typeof cursor.x === 'number' &&
              typeof cursor.y === 'number' &&
              Math.abs(cursor.x) <= 1e7 &&
              Math.abs(cursor.y) <= 1e7
            ))
        ) {
          states.delete(id);
          continue;
        }
        context.awarenessId = id;
        const activity = parseCanvasActivity(sample?.activity);
        if (
          activity &&
          (!activity.nodeIds.length ||
            activity.nodeIds.length > 12 ||
            activity.nodeIds.some(id => id.length > 128) ||
            new Set(activity.nodeIds).size !== activity.nodeIds.length ||
            (activity.origins && !activity.positions) ||
            [activity.positions, activity.origins].some(
              points =>
                points &&
                ((activity.kind !== 'move' &&
                  !(
                    activity.kind === 'resize' && activity.nodeIds.length === 1
                  )) ||
                  points.length !== activity.nodeIds.length ||
                  points.some(
                    point => Math.abs(point.x) > 1e7 || Math.abs(point.y) > 1e7,
                  )),
            ))
        ) {
          states.delete(id);
          continue;
        }
        states.set(id, {
          canvas: {
            actorId: context.actorId,
            clientId: context.clientId,
            updatedAt: new Date().toISOString(),
            activity,
            cursor: cursor ? {x: cursor.x, y: cursor.y} : null,
          },
        });
      }
    },
  });

  // Authenticate with the authoritative Go session before subscribing to a room.
  private async admit(session: Session, token: string) {
    let join: {type?: unknown; client_id?: unknown};
    try {
      join = JSON.parse(token) as {type?: unknown; client_id?: unknown};
    } catch {
      throw new Error('Invalid join');
    }
    if (
      !join ||
      join.type !== 'join' ||
      typeof join.client_id !== 'string' ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(join.client_id)
    )
      throw new Error('Invalid join');
    session.clientId = join.client_id;
    const commands = new WebSocket(
      'ws://127.0.0.1:' +
        session.port +
        '/api/internal/canvases/' +
        session.room +
        '/commands',
      {
        headers: {
          'X-Canvas-Runtime': this.config.token,
          Origin: session.origin,
          Cookie: session.cookie,
        },
        maxPayload: 16 << 20,
        perMessageDeflate: false,
        handshakeTimeout: 5000,
      },
    );
    session.commands = commands;
    await new Promise<void>((resolve, reject) => {
      commands.once('open', () => commands.send(token));
      commands.on('message', data => {
        const payload = data.toString();
        if (!session.actorId) {
          let packet: {type?: unknown; actor_id?: unknown};
          try {
            packet = JSON.parse(payload) as {
              type?: unknown;
              actor_id?: unknown;
            };
          } catch {
            commands.terminate();
            reject(new Error('Invalid admission packet'));
            return;
          }
          if (
            !packet ||
            packet.type === 'error' ||
            typeof packet.actor_id !== 'string' ||
            !packet.actor_id
          ) {
            reject({reason: payload});
            return;
          }
          session.actorId = packet.actor_id;
          resolve();
        }
        if (session.browser.bufferedAmount > 16 << 20)
          session.browser.close(1013);
        else if (session.peer) session.peer.sendStateless(payload);
        else if (session.pending.length < 16) session.pending.push(payload);
        else session.browser.close(1013);
      });
      commands.on('error', () => commands.terminate());
      commands.once('close', () => {
        if (session.actorId) session.browser.close();
        else reject(new Error('Admission closed'));
      });
    });
  }

  onApplicationBootstrap() {
    const server: Server = this.adapter.httpAdapter.getHttpServer();
    const expected = Buffer.from(this.config.token);
    server.on('upgrade', (request, socket, head) => {
      const room = request.url?.match(/^\/live\/([a-f0-9-]{36})$/)?.[1];
      const port = request.headers['x-canvas-command-port'];
      const supplied = Buffer.from(
        String(request.headers['x-canvas-runtime'] ?? ''),
      );
      const portNumber =
        typeof port === 'string' && /^[1-9]\d{0,4}$/.test(port)
          ? Number(port)
          : 0;
      if (
        !room ||
        typeof port !== 'string' ||
        portNumber < 1 ||
        portNumber > 65535 ||
        supplied.length !== expected.length ||
        !timingSafeEqual(supplied, expected)
      ) {
        socket.destroy();
        return;
      }
      this.sockets.handleUpgrade(request, socket, head, browser => {
        const session: Session = {
          browser,
          room,
          port,
          cookie: request.headers.cookie ?? '',
          origin: request.headers.origin ?? '',
          pending: [],
        };
        const client = this.rooms.handleConnection(
          browser,
          new Request('http://localhost/live/' + room),
          {session},
        );
        browser.on('message', (data, binary) => {
          if (!binary || !Buffer.isBuffer(data)) return browser.close(1003);
          client.handleMessage(data);
        });
        browser.on('pong', () => client.touch());
        browser.on('error', () => browser.terminate());
        browser.once('close', () => {
          client.handleClose();
          session.commands?.terminate();
        });
      });
    });
  }
  async onApplicationShutdown() {
    for (const client of this.sockets.clients) client.terminate();
    this.sockets.close();
    await this.rooms.destroy();
  }
}
