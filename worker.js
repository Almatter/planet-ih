import { DurableObject } from 'cloudflare:workers';
import { cleanAvatar } from './avatar.js';
import { defaultAmbience } from './ambience.js';
import { capacity, chatText, colors, height, historyLimit, maxMuteSeconds, position, roomIdPattern, sameAvatar, uniqueName, validAmbience, width } from './room-rules.js';

const roomLifetime = 24 * 60 * 60 * 1000;
const maximumSessions = 128;
const socketOpen = 1;

export default {
  fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/health') {
      return Response.json({ service: 'planet-ih-multiplayer', version: 2 });
    }
    const [, roomId] = /^\/rooms\/([^/]+)$/.exec(url.pathname) ?? [];
    if (!roomIdPattern.test(roomId ?? '')) return new Response('Room endpoint not found', { status: 404 });
    const origin = request.headers.get('Origin');
    const allowedOrigin = origin === env.SITE_ORIGIN ||
      (env.LOCAL_SITE_ORIGIN && origin === env.LOCAL_SITE_ORIGIN);
    if (!allowedOrigin) return new Response('Origin not allowed', { status: 403 });
    if (request.method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('WebSocket upgrade required', { status: 426 });
    }
    return env.ROOMS.get(env.ROOMS.idFromName(roomId)).fetch(request);
  },
};

function send(socket, packet) {
  if (socket.readyState !== socketOpen) return;
  try {
    socket.send(JSON.stringify(packet));
  } catch {
    // A mobile client can disconnect between the ready-state check and send.
  }
}

function readPacket(raw) {
  if (typeof raw !== 'string' || raw.length > 4096) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export class HangoutRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    ctx.blockConcurrencyWhile(async () => {
      const saved = await ctx.storage.get(['room', 'chat']);
      this.room = saved.get('room');
      this.chat = saved.get('chat') ?? [];
      if (this.chat.some(entry => !entry.id)) {
        this.chat = this.chat.map(entry => entry.id ? entry : { ...entry, id: crypto.randomUUID() });
        await ctx.storage.put('chat', this.chat);
      }
    });
  }

  fetch() {
    if (this.ctx.getWebSockets().filter(socket => socket.readyState === socketOpen).length >= capacity + 8) {
      return new Response('Room is busy', { status: 503 });
    }
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  sockets() {
    return this.ctx.getWebSockets().filter(socket => socket.readyState === socketOpen && socket.deserializeAttachment());
  }

  broadcast(packet, except) {
    for (const socket of this.sockets()) if (socket !== except) send(socket, packet);
  }

  rosterState() {
    const sessions = this.sockets().map(socket => socket.deserializeAttachment());
    return {
      players: sessions.map(session => session.player),
      mutes: sessions.filter(session => session.mutedUntil > Date.now())
        .map(session => [session.player.id, session.mutedUntil]),
    };
  }

  async join(socket, packet) {
    if (packet?.type !== 'join' || typeof packet.token !== 'string' || !roomIdPattern.test(packet.token)) {
      socket.close(4000, 'Invalid room session');
      return;
    }
    const { token } = packet;
    if (!this.room && packet.create === true) {
      this.room = { host: token, ambience: defaultAmbience, expires: Date.now() + roomLifetime, sessions: 0 };
      await this.ctx.storage.put('room', this.room);
      await this.ctx.storage.setAlarm(this.room.expires);
    }
    if (!this.room || this.room.closed || this.room.expires <= Date.now()) {
      socket.close(4001, 'This room is closed or has expired.');
      return;
    }
    const key = `session:${token}`;
    const saved = await this.ctx.storage.get(key);
    if (socket.readyState !== socketOpen) return;
    if (saved?.kicked) {
      socket.close(4003, 'The host removed you from the room.');
      return;
    }

    const isHost = token === this.room.host;
    const active = this.sockets();
    const previous = active.find(peer => peer.deserializeAttachment().token === token);
    const others = active.filter(peer => peer !== previous).map(peer => peer.deserializeAttachment().player);
    if (!isHost && others.filter(player => player.color !== colors[0]).length >= capacity - 1) {
      socket.close(4002, 'This room is full.');
      return;
    }
    if (!saved && this.room.sessions >= maximumSessions) {
      socket.close(4002, 'This room has reached its session limit.');
      return;
    }

    const prior = previous?.deserializeAttachment();
    const profile = prior?.player ?? saved?.player;
    const color = isHost ? colors[0] : colors.slice(1).find(candidate => !others.some(player => player.color === candidate));
    const spawn = isHost ? position(width / 2, height / 2) :
      position(width / 2 + (others.length % 4 - 1.5) * 70, height / 2 + 53 + 58 * Math.floor(others.length / 4));
    const player = {
      id: profile?.id ?? crypto.randomUUID(),
      name: uniqueName(profile?.name ?? packet.name, others),
      color: profile?.color && !others.some(entry => entry.color === profile.color) ? profile.color : color,
      avatar: profile?.avatar ?? cleanAvatar(packet.avatar),
      ...(profile ? position(profile.x, profile.y) : spawn),
    };
    if (!saved) this.room.sessions++;
    const session = {
      player,
      mutedUntil: prior?.mutedUntil ?? saved?.mutedUntil ?? 0,
      muteDuration: prior?.muteDuration ?? saved?.muteDuration ?? 0,
    };
    await this.ctx.storage.put({ room: this.room, [key]: session });
    if (socket.readyState !== socketOpen) return;
    previous?.close(4004, 'This session resumed in another tab.');
    socket.serializeAttachment({ ...session, token });
    const roster = this.rosterState();
    send(socket, {
      type: 'welcome', player, ...roster, host: isHost, chat: this.chat, ambience: this.room.ambience,
      profileEditing: true,
      mutedUntil: session.mutedUntil, muteDuration: session.muteDuration,
    });
    this.broadcast({ type: 'roster', ...roster }, socket);
  }

  async webSocketMessage(socket, raw) {
    const packet = readPacket(raw);
    const session = socket.deserializeAttachment();
    if (!session) {
      return this.ctx.blockConcurrencyWhile(() => this.join(socket, packet));
    }
    if (!packet || this.room.closed || socket.readyState !== socketOpen) return;
    const now = Date.now();
    const { player, token } = session;
    if (packet.type === 'move') {
      if (!Number.isFinite(packet.x) || !Number.isFinite(packet.y) || now - (session.lastMove ?? 0) < 65) return;
      Object.assign(player, position(packet.x, packet.y));
      session.lastMove = now;
      socket.serializeAttachment(session);
      this.broadcast({ type: 'move', id: player.id, x: player.x, y: player.y }, socket);
      return;
    }

    if (packet.type === 'say') {
      if (session.mutedUntil > now || now - (session.lastSay ?? 0) < 500) return;
      const text = chatText(packet.text);
      if (!text) return;
      session.lastSay = now;
      socket.serializeAttachment(session);
      const entry = { id: crypto.randomUUID(), playerId: player.id, name: player.name, color: player.color, text };
      this.chat = [...this.chat.slice(1 - historyLimit), entry];
      await this.ctx.storage.put('chat', this.chat);
      this.broadcast({ type: 'chat', entry });
      return;
    }

    if (packet.type === 'profile') {
      await this.ctx.blockConcurrencyWhile(() => this.updateProfile(socket, packet));
      return;
    }
    if (token !== this.room.host) return;
    if (packet.type === 'ambience' && validAmbience(packet.ambience)) {
      const { backdrop, track } = packet.ambience;
      this.room.ambience = { backdrop, track };
      await this.ctx.storage.put('room', this.room);
      this.broadcast({ type: 'ambience', ambience: this.room.ambience });
    } else if (packet.type === 'close') {
      await this.ctx.blockConcurrencyWhile(() => this.closeRoom());
    } else if (packet.type === 'mute' || packet.type === 'kick') {
      await this.ctx.blockConcurrencyWhile(() => this.moderate(packet, now));
    } else if (packet.type === 'chat-edit' || packet.type === 'chat-delete') {
      await this.ctx.blockConcurrencyWhile(() => this.moderateChat(socket, packet));
    }
  }

  async updateProfile(socket, packet) {
    if (typeof packet.name !== 'string' || !packet.avatar || typeof packet.avatar !== 'object') return;
    const session = socket.deserializeAttachment();
    if (socket.readyState !== socketOpen || !session) return;
    const { player, token, mutedUntil, muteDuration } = session;
    const others = this.rosterState().players.filter(other => other.id !== player.id);
    const name = uniqueName(packet.name, others);
    const avatar = cleanAvatar(packet.avatar);
    const update = { type: 'profile', id: player.id, name, avatar };
    if (player.name === name && sameAvatar(avatar, player.avatar)) {
      send(socket, update);
      return;
    }
    Object.assign(player, { name, avatar });
    await this.ctx.storage.put(`session:${token}`, { player, mutedUntil, muteDuration });
    if (socket.readyState === socketOpen) socket.serializeAttachment(session);
    this.broadcast(update);
  }

  async moderateChat(socket, packet) {
    const index = this.chat.findIndex(entry => entry.id === packet.id);
    if (index < 0) {
      send(socket, { type: 'chat-delete', id: packet.id });
      return;
    }
    if (packet.type === 'chat-edit') {
      const text = chatText(packet.text);
      if (!text || text === this.chat[index].text) return;
      this.chat[index] = { ...this.chat[index], text, edited: true };
      await this.ctx.storage.put('chat', this.chat);
      this.broadcast({ type: 'chat-edit', id: packet.id, text });
    } else {
      this.chat.splice(index, 1);
      await this.ctx.storage.put('chat', this.chat);
      this.broadcast({ type: 'chat-delete', id: packet.id });
    }
  }

  async moderate(packet, now) {
    const target = this.sockets().find(socket => socket.deserializeAttachment().player.id === packet.id);
    const session = target?.deserializeAttachment();
    if (!session || session.token === this.room.host) return;
    const key = `session:${session.token}`;
    if (packet.type === 'kick') {
      await this.ctx.storage.put(key, { kicked: true });
      target.serializeAttachment(null);
      target.close(4003, 'The host removed you from the room.');
    } else if (Number.isInteger(packet.seconds) && packet.seconds >= 0 && packet.seconds <= maxMuteSeconds) {
      const duration = packet.seconds * 1000;
      const until = duration ? now + duration : 0;
      session.mutedUntil = until;
      session.muteDuration = duration;
      await this.ctx.storage.put(key, { player: session.player, mutedUntil: until, muteDuration: duration });
      if (target.readyState === socketOpen) {
        target.serializeAttachment(session);
        send(target, { type: 'mute', mutedUntil: until, muteDuration: duration });
      }
    }
    this.broadcast({ type: 'roster', ...this.rosterState() });
  }

  webSocketClose(socket) {
    socket.close();
    this.broadcast({ type: 'roster', ...this.rosterState() }, socket);
  }

  webSocketError(socket) {
    this.webSocketClose(socket);
  }

  async closeRoom() {
    this.room.closed = true;
    await this.ctx.storage.put('room', { closed: true, expires: this.room.expires });
    for (const socket of this.ctx.getWebSockets()) socket.close(4001, 'The room was closed.');
    const records = await this.ctx.storage.list({ prefix: 'session:' });
    if (records.size) await this.ctx.storage.delete([...records.keys()]);
    await this.ctx.storage.delete('chat');
    this.chat = [];
  }

  async alarm() {
    for (const socket of this.ctx.getWebSockets()) socket.close(4001, 'This room has expired.');
    this.room = undefined;
    this.chat = [];
    await this.ctx.storage.deleteAll();
  }
}
