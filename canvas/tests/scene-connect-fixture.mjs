// Use the installed SDK protocol and client schema in the Go socket tests too.
import {getTlsyncProtocolVersion} from '@tldraw/sync-core';
import {createTLSchema, defaultShapeSchemas} from '@tldraw/tlschema';
import {T} from '@tldraw/validate';

const schema = createTLSchema({
  shapes: {
    group: defaultShapeSchemas.group,
    glowloom: {
      props: {w: T.positiveNumber, h: T.positiveNumber, kind: T.string},
    },
  },
  bindings: {reference: {props: {}}},
});

export function connectScene(id, clock = -1) {
  return {
    type: 'connect',
    connectRequestId: id,
    protocolVersion: getTlsyncProtocolVersion(),
    lastServerClock: clock,
    schema: schema.serialize(),
  };
}
if (import.meta.main)
  process.stdout.write(JSON.stringify(connectScene('go-socket')));
