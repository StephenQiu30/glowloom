import {
  Database,
  type DatabaseConfiguration,
} from '@hocuspocus/extension-database';
import {
  Server,
  type ServerConfiguration,
  type onAuthenticatePayload,
} from '@hocuspocus/server';

export type CanvasServerOptions = Pick<
  Partial<ServerConfiguration>,
  | 'port'
  | 'address'
  | 'debounce'
  | 'maxDebounce'
  | 'beforeHandleMessage'
  | 'websocketOptions'
> & {
  authorize: (
    request: onAuthenticatePayload,
  ) => Promise<'read-write' | 'readonly' | false>;
  /** The host returns the existing binary state or a trusted SDK seed. */
  database: DatabaseConfiguration;
};

/** Host owns authorization and durable Yjs bytes. No implicit public rooms. */
export function createCanvasServer({
  authorize,
  database,
  ...options
}: CanvasServerOptions) {
  return new Server({
    address: '127.0.0.1',
    quiet: true,
    stopOnSignals: false,
    ...options,
    async onAuthenticate(request) {
      const access = await authorize(request);
      if (access !== 'read-write' && access !== 'readonly')
        throw new Error('Access denied');
      request.connectionConfig.readOnly = access === 'readonly';
    },
    extensions: [
      new Database({
        ...database,
        async fetch(request) {
          const bytes = await database.fetch(request);
          if (!bytes?.length) throw new Error('Missing Canvas document');
          return bytes;
        },
      }),
    ],
  });
}
