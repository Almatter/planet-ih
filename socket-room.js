import { Room } from './room.js?v=17';
import { chatText, validAmbience } from './room-rules.js?v=19';

export class SocketRoom extends Room {
  constructor(local, { change, status, chat, ambience, mute, replaceChat, reviseChat, profile }) {
    super(local, change, undefined, chat, ambience, mute);
    this.onStatus = status;
    this.replaceChat = replaceChat;
    this.reviseChat = reviseChat;
    this.onProfile = profile;
    this.roomMutes = new Map();
    this.failures = 0;
  }

  connect(endpoint, session) {
    this.url = new URL(`/rooms/${session.id}`, endpoint);
    this.session = session;
    this.resume();
  }

  resume() {
    if (this.closed || !this.session || this.socket || navigator.onLine === false) return;
    this.ready = false;
    let socket;
    try {
      socket = new WebSocket(this.url);
    } catch {
      this.onStatus('Could not open the multiplayer connection.', true);
      return;
    }
    this.socket = socket;
    this.connectionDeadline = Date.now() + 12000;
    socket.addEventListener('open', () => {
      if (this.socket !== socket) return;
      const { name, avatar } = this.local;
      const { token, create } = this.session;
      this.send({ type: 'join', token, create, name, avatar });
    });
    socket.addEventListener('message', ({ data }) => {
      if (this.socket !== socket || typeof data !== 'string') return;
      if (data === 'pong') this.probeDeadline = 0;
      else this.receive(JSON.parse(data));
    });
    socket.addEventListener('close', event => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.ready = false;
      this.probeDeadline = 0;
      if (event.code >= 4000 && event.code <= 4004) {
        this.onStatus(event.reason || 'The multiplayer connection ended.', true);
        return;
      }
      if (++this.failures >= 3 && !this.joined && !this.session.resume) {
        this.onStatus('The room service could not be reached. Try again in a moment.', true);
        return;
      }
      this.retryAt = Date.now() + Math.min(15000, 1000 * 2 ** (this.failures - 1));
      this.onStatus('Connection interrupted. Reconnecting…');
    });
  }

  send(packet) {
    if (this.socket?.readyState !== WebSocket.OPEN || this.socket.bufferedAmount >= 16384) return false;
    this.socket.send(JSON.stringify(packet));
    return true;
  }

  probe() {
    if (this.ready && this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send('ping');
      this.probeDeadline = Date.now() + 8000;
    } else {
      this.resume();
    }
  }

  replaceRoster(players) {
    const roster = new Map();
    const now = performance.now();
    for (const player of players) {
      roster.set(player.id, player.id === this.local.id ? this.local : player);
      this.recordPosition(player, now);
    }
    for (const id of this.positionSamples.keys()) {
      if (!roster.has(id)) this.positionSamples.delete(id);
    }
    this.players = roster;
  }

  receive(packet) {
    if (packet?.type === 'welcome') {
      this.ready = true;
      this.joined = true;
      this.failures = 0;
      this.isHost = packet.host;
      this.profileEditing = packet.profileEditing === true;
      this.session.create = false;
      this.session.resume = true;
      Object.assign(this.local, packet.player);
      this.lastX = this.local.x;
      this.lastY = this.local.y;
      this.positionSamples.clear();
      this.replaceRoster(packet.players);
      this.roomMutes = new Map(packet.mutes);
      this.replaceChat(packet.chat);
      this.applyAmbience(packet.ambience);
      this.updateMute(packet);
      this.onChange(true);
      return;
    }
    if (!this.ready || !packet) return;
    if (packet.type === 'roster') {
      this.replaceRoster(packet.players);
      this.roomMutes = new Map(packet.mutes);
      this.onChange(false);
    } else if (packet.type === 'move') {
      const player = this.players.get(packet.id);
      if (!player || player === this.local) return;
      Object.assign(player, { x: packet.x, y: packet.y });
      this.recordPosition(player, performance.now());
    } else if (packet.type === 'chat') {
      this.onChat([packet.entry], false);
    } else if (packet.type === 'chat-edit' || packet.type === 'chat-delete') {
      this.reviseChat(packet);
    } else if (packet.type === 'profile') {
      const player = this.players.get(packet.id);
      if (!player) return;
      Object.assign(player, { name: packet.name, avatar: packet.avatar });
      if (player === this.local) this.onProfile(player);
      this.onChange(false);
    } else if (packet.type === 'mute') {
      this.updateMute(packet);
    } else if (packet.type === 'ambience') {
      this.applyAmbience(packet.ambience);
    }
  }

  updateMute({ mutedUntil, muteDuration }) {
    this.mutedUntil = mutedUntil;
    this.onMute(this.muteRemaining() ? muteDuration : 0);
  }

  muteRemaining(id) {
    if (id === undefined) return super.muteRemaining();
    return Math.max(0, (this.roomMutes.get(id) ?? 0) - Date.now());
  }

  say(value) {
    const text = chatText(value);
    return Boolean(this.ready && text && !this.muteRemaining() && this.send({ type: 'say', text }));
  }

  updateProfile(name, avatar) {
    return Boolean(this.ready && this.profileEditing && this.send({ type: 'profile', name, avatar }));
  }

  moderateChat(id, text) {
    const packet = text === undefined ? { type: 'chat-delete', id } : { type: 'chat-edit', id, text: chatText(text) };
    return Boolean(this.ready && this.isHost && this.send(packet));
  }

  setAmbience(ambience) {
    if (this.ready && this.isHost && validAmbience(ambience)) this.send({ type: 'ambience', ambience });
  }

  setMute(id, seconds) {
    return Boolean(this.ready && this.isHost && this.send({ type: 'mute', id, seconds }));
  }

  kick(id) {
    return Boolean(this.ready && this.isHost && this.send({ type: 'kick', id }));
  }

  tick() {
    const now = Date.now();
    if (this.probeDeadline && now > this.probeDeadline) {
      this.suspend();
      this.onStatus('Connection interrupted. Reconnecting…');
    }
    if (!this.ready) {
      if (this.socket && now > this.connectionDeadline) this.socket.close();
      if (!this.socket && now >= (this.retryAt ?? 0)) this.resume();
      return;
    }
    const { x, y } = this.local;
    if ((x !== this.lastX || y !== this.lastY) && this.send({ type: 'move', x, y })) {
      this.lastX = x;
      this.lastY = y;
    }
    let changed = false;
    for (const [id, until] of this.roomMutes) {
      if (until > now) continue;
      this.roomMutes.delete(id);
      changed = true;
    }
    if (changed) this.onChange(false);
  }

  end() {
    if (!this.ready || !this.isHost) return false;
    return this.send({ type: 'close' });
  }

  suspend() {
    this.ready = false;
    this.probeDeadline = 0;
    this.socket?.close();
    this.socket = undefined;
  }

  close() {
    this.closed = true;
    this.suspend();
  }
}
