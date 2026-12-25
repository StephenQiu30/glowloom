import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
const [token, project] = process.argv.slice(2);
const tasks = new Map();
const messages = new Map();
const server = createServer(async (req, res) => {
  const reply = (value, status = 200, type = 'application/a2a+json') =>
    res.writeHead(status, {'Content-Type': type}).end(JSON.stringify(value));
  if (
    req.headers.authorization !== 'Bearer ' + token ||
    req.headers['a2a-version'] !== '1.0'
  )
    return reply({}, 403);
  if (req.url === '/.well-known/agent-card.json')
    return reply(
      {
        name: 'reviewer',
        version: '1.0',
        description: 'Read-only evidence review',
        supportedInterfaces: [
          {url: origin, protocolBinding: 'HTTP+JSON', protocolVersion: '1.0'},
        ],
        securitySchemes: {bearer: {httpAuthSecurityScheme: {scheme: 'Bearer'}}},
        security: [{bearer: []}],
        capabilities: {
          extensions: [
            {
              uri: 'https://glowloom.dev/extensions/readonly-task/v1',
              params: {digest: 'a'.repeat(64)},
            },
            {
              uri: 'https://glowloom.dev/extensions/continuity-review/v1',
              params: {digest: 'a'.repeat(64)},
            },
          ],
        },
        defaultInputModes: ['application/json'],
        defaultOutputModes: ['application/json'],
        skills: [
          {
            id: 'continuity',
            name: 'review',
            description: 'Review references',
            tags: ['continuity'],
          },
        ],
      },
      200,
      'application/json',
    );
  if (req.url === '/message:send' && req.method === 'POST') {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const {message} = JSON.parse(Buffer.concat(chunks).toString());
    const input = message.parts[0].data;
    if (
      input.projectId !== project ||
      input.delegationId !== message.messageId ||
      input.deadline <= Date.now() ||
      !input.readOnly ||
      input.maxTasks !== 1 ||
      input.skillDigest !== 'a'.repeat(64) ||
      input.sources.some(s => s.excerpt || s.title)
    )
      return reply({}, 403);
    const key = input.delegationId;
    const previous = messages.get(key);
    if (previous) {
      if (previous.digest !== JSON.stringify(message)) return reply({}, 409);
      return reply({task: previous.task});
    }
    const task = {
      id: randomUUID(),
      contextId: randomUUID(),
      status: {state: 'TASK_STATE_WORKING'},
    };
    tasks.set(task.id, {task, input});
    messages.set(key, {digest: JSON.stringify(message), task});
    if (input.stepId === 'drop') return res.destroy();
    return reply({task});
  }
  const key = req.url.split('/').at(-1).split(':')[0];
  const entry = tasks.get(key);
  if (!entry) return reply({}, 404);
  const {task, input} = entry;
  if (req.url.endsWith(':cancel')) task.status.state = 'TASK_STATE_CANCELED';
  else if (
    input.stepId !== 'wait' &&
    input.task !== 'wait' &&
    task.status.state === 'TASK_STATE_WORKING'
  ) {
    task.status.state = 'TASK_STATE_COMPLETED';
    task.artifacts = [
      {
        artifactId: randomUUID(),
        parts: [
          {
            mediaType: 'application/json',
            data: {
              delegationId: input.delegationId,
              ...(input.task
                ? {output: '复核建议'}
                : {
                    review: {
                      findings: [
                        {
                          judgment: 'insufficient',
                          statement: '仅一条证据，无法判定跨集一致性。',
                          citations: [input.sources[0].key],
                        },
                      ],
                    },
                  }),
            },
          },
        ],
      },
    ];
  }
  return reply(task);
});
let origin;
server.listen(0, '127.0.0.1', () => {
  origin = 'http://127.0.0.1:' + server.address().port;
  process.send(origin);
});
process.on('disconnect', () => server.close());
