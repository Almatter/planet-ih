import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

const endpoint = process.env.PLANET_IH_TEST_SOCKET ?? 'ws://127.0.0.1:8787';
const origin = process.env.PLANET_IH_TEST_ORIGIN ?? 'http://127.0.0.1:8786';
const roomId = crypto.randomUUID();
const hostToken = crypto.randomUUID();
const guestToken = crypto.randomUUID();
const sockets = [];

async function connect(token, name, create = false) {
  const socket = new WebSocket(new URL(`/rooms/${roomId}`, endpoint), { headers: { Origin: origin } });
  sockets.push(socket);
  const messages = [];
  socket.addEventListener('message', event => messages.push(JSON.parse(event.data)));
  const closed = once(socket, 'close');
  await once(socket, 'open', { signal: AbortSignal.timeout(5000) });
  const send = packet => socket.send(JSON.stringify(packet));
  send({ type: 'join', token, name, create, avatar: { body: 'Small', hair: 'Braids' } });

  return {
    socket, closed, send,
    async receive(predicate) {
      const end = Date.now() + 5000;
      do {
        const index = messages.findIndex(predicate);
        if (index !== -1) return messages.splice(index, 1)[0];
        await delay(15);
      } while (Date.now() < end);
      assert.fail('Did not receive the expected room message');
    },
  };
}

try {
  const host = await connect(hostToken, 'Oak', true);
  const created = await host.receive(packet => packet.type === 'welcome');
  assert.equal(created.host, true);

  const guest = await connect(guestToken, 'Fern', true);
  const joined = await guest.receive(packet => packet.type === 'welcome');
  assert.equal(joined.host, false);
  assert.equal(joined.player.avatar.hair, 'Braids');
  await host.receive(packet => packet.type === 'roster' && packet.players.length === 2);

  guest.send({ type: 'close' });
  guest.send({ type: 'kick', id: created.player.id });
  guest.send({ type: 'move', id: created.player.id, x: 900, y: 320 });
  const movement = await host.receive(packet => packet.type === 'move');
  assert.equal(movement.id, joined.player.id);
  assert.equal(movement.x, 580);

  host.send({ type: 'say', text: 'Welcome to the tea house' });
  const greeting = (await guest.receive(packet => packet.type === 'chat')).entry;
  guest.send({ type: 'chat-delete', id: greeting.id });
  guest.send({ type: 'chat-edit', id: greeting.id, text: 'Unauthorized edit' });
  guest.send({ type: 'profile', id: created.player.id, name: 'Fern Willow', avatar: { body: 'Large', hair: 'Bob' } });
  const update = await host.receive(packet => packet.type === 'profile');
  assert.equal(update.id, joined.player.id);
  assert.equal(update.name, 'Fern Willow');
  assert.equal(update.avatar.hair, 'Bob');
  assert.equal(update.avatar.body, 'Large');
  assert.equal(Object.hasOwn(update, 'players'), false);

  guest.send({ type: 'say', text: 'Please remove this' });
  const unwanted = (await guest.receive(packet => packet.type === 'chat' && packet.entry.text === 'Please remove this')).entry;
  await delay(500);
  host.send({ type: 'chat-edit', id: greeting.id, text: 'Welcome to Isekai Hell' });
  const edited = await guest.receive(packet => packet.type === 'chat-edit');
  assert.equal(edited.id, greeting.id);
  assert.equal(edited.text, 'Welcome to Isekai Hell');
  host.send({ type: 'chat-delete', id: unwanted.id });
  const removed = await guest.receive(packet => packet.type === 'chat-delete');
  assert.equal(removed.id, unwanted.id);

  host.send({ type: 'mute', id: joined.player.id, seconds: 30 });
  await guest.receive(packet => packet.type === 'mute');
  guest.send({ type: 'say', text: 'This should be blocked' });
  guest.socket.close();
  await guest.closed;

  const returning = await connect(guestToken, 'Different name');
  const rejoined = await returning.receive(packet => packet.type === 'welcome');
  assert.equal(rejoined.player.id, joined.player.id);
  assert.equal(rejoined.player.name, 'Fern Willow');
  assert.equal(rejoined.player.avatar.hair, 'Bob');
  assert.ok(rejoined.mutedUntil > Date.now());
  assert.deepEqual(rejoined.chat.map(entry => [entry.text, entry.edited]), [['Welcome to Isekai Hell', true]]);

  const otherGuests = [];
  for (let index = 0; index < 6; index++) {
    const other = await connect(crypto.randomUUID(), `Guest ${index + 2}`);
    const welcome = await other.receive(packet => packet.type === 'welcome');
    assert.equal(welcome.players.length, index + 3);
    assert.equal(new Set(welcome.players.map(player => player.color)).size, index + 3);
    otherGuests.push(other);
  }
  const full = await connect(crypto.randomUUID(), 'Overflow');
  assert.equal((await full.closed)[0].code, 4002);

  host.send({ type: 'kick', id: joined.player.id });
  assert.equal((await returning.closed)[0].code, 4003);
  const kicked = await connect(guestToken, 'Fern');
  assert.equal((await kicked.closed)[0].code, 4003);
  host.send({ type: 'close' });
  assert.equal((await host.closed)[0].code, 4001);
  assert.equal((await otherGuests[0].closed)[0].code, 4001);

  const late = await connect(crypto.randomUUID(), 'Lark');
  assert.equal((await late.closed)[0].code, 4001);
  console.log('Room creation, avatar updates, movement, chat moderation, resume, mute, kick and close passed.');
} finally {
  for (const socket of sockets) socket.close();
}
