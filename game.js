import { Room, capacity, chatLimit, maxMuteSeconds, cleanName, colors, width, height, position } from './room.js?v=17';
import { SocketRoom } from './socket-room.js?v=19';
import { multiplayerEndpoint } from './multiplayer-config.js?v=17';
import { historyLimit, roomIdPattern, sameAvatar } from './room-rules.js?v=19';
import { avatarArtReady, avatarBounds, avatarOptions, cleanAvatar, drawAvatar, setPublishedAvatarLayout, walkPose } from './avatar.js?v=14';
import { loadAvatarLayout } from './avatar-layout.js?v=14';
import { backdrops, defaultAmbience, tracks } from './ambience.js';
import { RoomAudio } from './room-audio.js';

const byId = id => document.getElementById(id);
const canvas = byId('field');
const context = canvas.getContext('2d');
const nameInput = byId('name');
const status = byId('status');
const hideNames = byId('hide-names');
const musicEnabled = byId('music-enabled');
const sfxEnabled = byId('sfx-enabled');
const backdropSelect = byId('backdrop');
const trackSelect = byId('track');
const audio = new RoomAudio();
const messageInput = byId('message');
const chatHistory = byId('chat-history');
const chatLog = byId('chat-log');
const chatNotice = byId('chat-notice');
const chatEnd = byId('chat-end');
const avatarEditor = byId('avatar-editor');
const applyProfile = byId('apply-profile');
const profileStatus = byId('profile-status');
const editChatDialog = byId('edit-chat-dialog');
const editChatText = byId('edit-chat-text');
const chatRows = new Map();
const shareReply = byId('share-reply');
const joinDraftKey = 'planet-ih-join-draft';
const socketSessionKey = 'planet-ih-multiplayer-session';
const usesWebSockets = new URLSearchParams(location.search).get('multiplayer') !== '0';
const socketEndpoint = ['127.0.0.1', 'localhost'].includes(location.hostname)
  ? 'ws://127.0.0.1:8787' : multiplayerEndpoint;
const preview = byId('avatar-preview');
const previewContext = preview.getContext('2d');
const previewAngles = document.querySelectorAll('[data-angle]');
const muteDialog = byId('mute-dialog');
const muteTime = byId('mute-time');
const muteUnit = byId('mute-unit');
const pageTitle = document.title;
const keys = new Set();
const bubbles = new Map();
let poses = new Map();
const directions = { w: 'up', a: 'left', s: 'down', d: 'right', arrowup: 'up', arrowleft: 'left', arrowdown: 'down', arrowright: 'right' };
let mode = 'solo';
let room;
let inviteId;
let destination;
let unread = 0;
let mutingId;
let editingChatId;
let playerAvatar;
let previewAngle = 'south';

function loadProfile() {
  try {
    return JSON.parse(localStorage.getItem('planet-ih-profile'));
  } catch {
    return null;
  }
}

function saveProfile(name = cleanName(nameInput.value), avatar = playerAvatar) {
  try {
    localStorage.setItem('planet-ih-profile', JSON.stringify({ name, avatar }));
  } catch {
    // The profile still applies to the current tab.
  }
}

const profile = loadProfile();
nameInput.value = cleanName(profile?.name);
playerAvatar = cleanAvatar(profile?.avatar);

function updateAvatarPreview() {
  previewContext.clearRect(0, 0, preview.width, preview.height);
  const bounds = avatarBounds({ avatar: playerAvatar, x: 0, y: 0 });
  const zoom = Math.min((preview.width - 38) / (bounds.right - bounds.left), (preview.height - 44) / (bounds.bottom - bounds.top));
  const footY = (preview.height - (bounds.top + bounds.bottom) * zoom) / 2;
  drawAvatar(previewContext, playerAvatar, colors[0], preview.width / 2, footY, previewAngle, 0, zoom);
}

for (const button of previewAngles) {
  button.addEventListener('click', () => {
    previewAngle = button.dataset.angle;
    for (const angle of previewAngles) angle.setAttribute('aria-pressed', String(angle === button));
    preview.setAttribute('aria-label', `${button.textContent} view of your avatar`);
    updateAvatarPreview();
  });
}

for (const [key, choices] of Object.entries(avatarOptions)) {
  const field = document.createElement('div');
  const label = document.createElement('label');
  const select = document.createElement('select');
  select.id = `avatar-${key}`;
  label.htmlFor = select.id;
  const words = key.replace(/([A-Z])/g, ' $1').toLowerCase();
  label.textContent = words.charAt(0).toUpperCase() + words.slice(1);
  for (const value of choices) select.add(new Option(value, value));
  select.value = playerAvatar[key];
  select.addEventListener('change', () => {
    playerAvatar = { ...playerAvatar, [key]: select.value };
    if (!(room instanceof SocketRoom)) {
      room.local.avatar = playerAvatar;
      saveProfile();
    } else profileStatus.textContent = '';
    updateAvatarPreview();
  });
  field.append(label, select);
  byId('avatar-fields').append(field);
}
void avatarArtReady.then(loaded => {
  if (loaded) updateAvatarPreview();
  else setStatus('The avatar art could not load. Refresh to try again.');
});
void loadAvatarLayout().then(layout => {
  setPublishedAvatarLayout(layout);
  updateAvatarPreview();
}).catch(error => console.warn(error.message));

function setPreference(input, fallback) {
  const key = `planet-ih-${input.id}`;
  try {
    const saved = localStorage.getItem(key);
    input.checked = saved === null ? fallback : saved === 'true';
  } catch {
    input.checked = fallback;
  }
  input.addEventListener('change', () => {
    try {
      localStorage.setItem(key, String(input.checked));
    } catch {
      // Use the in-page setting when the browser disallows storage.
    }
  });
}
setPreference(hideNames, false);
setPreference(musicEnabled, false);
setPreference(sfxEnabled, true);

for (const [select, choices] of [[backdropSelect, backdrops], [trackSelect, tracks]]) {
  for (const [value, label] of Object.entries(choices)) select.add(new Option(label, value));
  select.addEventListener('change', () => {
    if (mode === 'host') room.setAmbience({ backdrop: backdropSelect.value, track: trackSelect.value });
  });
}

function updateAmbience(ambience) {
  const inRoom = mode === 'host' || mode === 'guest';
  canvas.dataset.backdrop = ambience.backdrop;
  backdropSelect.value = ambience.backdrop;
  trackSelect.value = ambience.track;
  byId('room-track').textContent = ambience.track === 'none' ? 'No room music' : `Room track · ${tracks[ambience.track]}`;
  audio.setTrack(inRoom && musicEnabled.checked ? ambience.track : 'none');
}

function unlockAudio() {
  if (musicEnabled.checked || sfxEnabled.checked) void audio.unlock();
}
addEventListener('click', unlockAudio, { capture: true });
addEventListener('keydown', unlockAudio, { capture: true });
musicEnabled.addEventListener('change', () => {
  updateAmbience(room.ambience);
  unlockAudio();
});
sfxEnabled.addEventListener('change', unlockAudio);

function nearChatBottom() {
  return chatHistory.scrollHeight - chatHistory.scrollTop - chatHistory.clientHeight < 28;
}

function updateUnread(count) {
  unread = count;
  document.title = unread ? `(${unread}) ${pageTitle}` : pageTitle;
  renderChatNotice();
}

function renderChatNotice() {
  const remaining = room?.muteRemaining() ?? 0;
  const muteAlert = remaining && !canSeeNewestMessage() ? `Chat muted · ${muteLength(remaining)} left` : '';
  const unreadAlert = unread === 1 ? '1 new chat message' : unread ? `${unread} new chat messages` : '';
  const alert = muteAlert || unreadAlert;
  chatNotice.hidden = !alert;
  if (chatNotice.textContent !== alert) chatNotice.textContent = alert;
}

function markChatRead() {
  if (unread && canSeeNewestMessage()) updateUnread(0);
}

function canSeeNewestMessage() {
  if (document.hidden || !nearChatBottom()) return false;
  const end = chatEnd.getBoundingClientRect();
  return end.top >= 0 && end.bottom <= document.documentElement.clientHeight;
}

new IntersectionObserver(markChatRead).observe(chatEnd);
document.addEventListener('visibilitychange', markChatRead);
chatHistory.addEventListener('scroll', markChatRead, { passive: true });
chatNotice.addEventListener('click', () => {
  chatHistory.scrollTop = chatHistory.scrollHeight;
  byId('chat-title').scrollIntoView({ block: 'center' });
  chatHistory.focus({ preventScroll: true });
  updateUnread(0);
});

function setStatus(message) {
  status.textContent = message;
}

function muteLength(ms) {
  const seconds = Math.ceil(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  const remainder = seconds % 60;
  return [hours && `${hours}h`, minutes && `${minutes}m`, remainder && `${remainder}s`].filter(Boolean).join(' ');
}

function updateMuteLimit() {
  muteTime.max = String(Math.floor(maxMuteSeconds / Number(muteUnit.value)));
}

function openMute(player) {
  mutingId = player.id;
  byId('mute-title').textContent = `Mute ${player.name}`;
  muteTime.value = '';
  muteUnit.value = '60';
  updateMuteLimit();
  muteDialog.showModal();
  muteTime.focus();
}

muteUnit.addEventListener('change', updateMuteLimit);
byId('cancel-mute').addEventListener('click', () => muteDialog.close());
byId('mute-form').addEventListener('submit', event => {
  event.preventDefault();
  if (!event.target.reportValidity()) return;
  const player = room.players.get(mutingId);
  const seconds = Number(muteTime.value) * Number(muteUnit.value);
  muteDialog.close();
  if (mode === 'host' && player && seconds > 0 && room.setMute(player.id, seconds)) {
    setStatus(`${player.name} was muted for ${muteLength(seconds * 1000)}.`);
  }
});

function updateChatAccess() {
  const remaining = room?.muteRemaining() ?? 0;
  const canChat = mode === 'host' || mode === 'guest';
  const disabled = !canChat || remaining > 0;
  if (messageInput.disabled !== disabled) {
    messageInput.disabled = disabled;
    byId('send-chat').disabled = disabled;
  }
  const placeholder = remaining ? 'Chat muted' : canChat ? 'Write a message' : 'Host or join to chat';
  if (messageInput.placeholder !== placeholder) messageInput.placeholder = placeholder;
  byId('mute-notice').hidden = !remaining;
  const countdown = remaining ? `${muteLength(remaining)} remaining.` : '';
  if (byId('mute-countdown').textContent !== countdown) byId('mute-countdown').textContent = countdown;
  renderChatNotice();
}

function showMute(duration) {
  byId('mute-reason').textContent = duration ? `The host muted your chat for ${muteLength(duration)}.` : '';
  byId('chat-status').hidden = true;
  updateChatAccess();
}
setInterval(updateChatAccess, 250);

function renderRoster() {
  const players = [...room.players.values()];
  byId('count').textContent = `${players.length} ${players.length === 1 ? 'player' : 'players'}`;
  byId('players').replaceChildren(...players.map(player => {
    const item = document.createElement('li');
    const swatch = document.createElement('span');
    swatch.className = 'swatch';
    swatch.style.backgroundColor = player.color;
    const name = document.createElement('span');
    name.className = 'player-name';
    name.textContent = player.name + (player === room.local ? ' (you)' : '');
    item.append(swatch, name);
    if (mode === 'host' && player !== room.local) {
      const moderation = document.createElement('span');
      moderation.className = 'moderation';
      const mute = document.createElement('button');
      const muted = Boolean(room.muteRemaining(player.id));
      mute.textContent = muted ? 'Unmute' : 'Mute';
      mute.setAttribute('aria-label', `${mute.textContent} ${player.name}`);
      mute.addEventListener('click', () => {
        if (!room.muteRemaining(player.id)) openMute(player);
        else if (room.setMute(player.id, 0)) setStatus(`${player.name} can chat again.`);
      });
      const kick = document.createElement('button');
      kick.className = 'kick';
      kick.textContent = 'Kick';
      kick.setAttribute('aria-label', `Kick ${player.name}`);
      kick.addEventListener('click', () => {
        if (room.kick(player.id) !== false) setStatus(`${player.name} was removed from the room.`);
      });
      moderation.append(mute, kick);
      item.append(moderation);
    }
    return item;
  }));
}

function setMode(next) {
  mode = next;
  byId('mode').textContent = { solo: 'Solo', host: 'Hosting', join: 'Joining', guest: 'In room' }[mode];
  byId('choices').hidden = mode !== 'solo';
  byId('hosting').hidden = mode !== 'host';
  byId('joining').hidden = mode !== 'join' || usesWebSockets;
  byId('socket-join').hidden = mode !== 'join' || !usesWebSockets;
  byId('invite').hidden = usesWebSockets;
  byId('socket-invite').hidden = mode !== 'host' || !usesWebSockets;
  byId('socket-connect').disabled = room instanceof SocketRoom;
  byId('browser-transfer').hidden = mode !== 'join' || byId('reply').disabled || !byId('browser-invite-fallback').value;
  byId('leave').hidden = mode === 'solo';
  byId('leave').textContent = mode === 'host' ? 'Close room' : mode === 'join' ? 'Cancel join' : 'Leave room';
  const canChat = mode === 'host' || mode === 'guest';
  const canEditProfile = canChat && room instanceof SocketRoom && room.profileEditing;
  byId('room-name').hidden = !canEditProfile && (mode === 'guest' || (usesWebSockets && mode === 'host'));
  const joining = mode === 'join' && (byId('reply').disabled || !byId('answer').hidden || room instanceof SocketRoom);
  nameInput.disabled = joining || byId('room-name').hidden;
  avatarEditor.hidden = joining || (canChat && !canEditProfile);
  applyProfile.hidden = profileStatus.hidden = !canEditProfile;
  document.querySelector('.audio-options').hidden = !canChat;
  updateChatAccess();
  updateAmbience(room?.ambience ?? defaultAmbience);
}

function showChat(entries, silent) {
  const follow = nearChatBottom() ||
    (!silent && entries.some(entry => entry.playerId === room.local.id));
  const incoming = silent ? 0 : entries.filter(entry => entry.playerId !== room.local.id).length;
  const added = document.createDocumentFragment();
  for (const { id, playerId, name, text, color, edited } of entries) {
    const row = document.createElement('li');
    const author = document.createElement('strong');
    const message = document.createElement('span');
    author.textContent = name;
    author.style.color = color;
    message.textContent = text;
    row.append(author, message);
    if (id) {
      const marker = document.createElement('small');
      marker.className = 'chat-edited';
      marker.textContent = ' (edited by host)';
      marker.hidden = !edited;
      row.append(marker);
      chatRows.set(id, { row, playerId, message, marker });
      if (room instanceof SocketRoom && room.isHost) row.append(chatModeration(id, name, message));
    }
    added.append(row);
    if (!silent) bubbles.set(playerId, { id, text, expires: performance.now() + 5000 + Array.from(text).length * 45 });
  }
  byId('chat-empty').hidden = true;
  chatLog.append(added);
  while (chatRows.size > historyLimit) reviseChat({ type: 'chat-delete', id: chatRows.keys().next().value });
  if (follow) chatHistory.scrollTop = chatHistory.scrollHeight;
  if (incoming) {
    if (sfxEnabled.checked) audio.chime();
    if (!canSeeNewestMessage()) updateUnread(unread + incoming);
  }
}

function chatModeration(id, name, message) {
  const actions = document.createElement('span');
  actions.className = 'chat-moderation';
  const edit = document.createElement('button');
  edit.textContent = 'Edit';
  edit.setAttribute('aria-label', `Edit message from ${name}`);
  edit.addEventListener('click', () => {
    editingChatId = id;
    editChatText.value = message.textContent;
    editChatDialog.showModal();
    editChatText.focus();
  });
  const remove = document.createElement('button');
  remove.textContent = 'Delete';
  remove.setAttribute('aria-label', `Delete message from ${name}`);
  remove.addEventListener('click', () => {
    if (!room.moderateChat(id)) reportChatError();
  });
  actions.append(edit, remove);
  return actions;
}

function reportChatError() {
  byId('chat-status').textContent = 'The connection is busy. Try again in a moment.';
  byId('chat-status').hidden = false;
}

function reviseChat({ type, id, text }) {
  const entry = chatRows.get(id);
  if (!entry) return;
  const bubble = bubbles.get(entry.playerId);
  if (type === 'chat-edit') {
    entry.message.textContent = text;
    entry.marker.hidden = false;
    if (bubble?.id === id) Object.assign(bubble, { text, fontSize: undefined });
  } else {
    entry.row.remove();
    chatRows.delete(id);
    if (bubble?.id === id) bubbles.delete(entry.playerId);
    if (editingChatId === id && editChatDialog.open) editChatDialog.close();
    byId('chat-empty').hidden = Boolean(chatLog.childElementCount);
  }
}

byId('cancel-edit-chat').addEventListener('click', () => editChatDialog.close());
byId('edit-chat-form').addEventListener('submit', event => {
  event.preventDefault();
  const text = Array.from(editChatText.value.trim()).slice(0, chatLimit).join('');
  if (!text) return;
  if (!room.moderateChat(editingChatId, text)) reportChatError();
  editChatDialog.close();
});

function updateMessageCount() {
  const characters = Array.from(messageInput.value);
  if (characters.length > chatLimit) messageInput.value = characters.slice(0, chatLimit).join('');
  byId('chat-count').textContent = `${Math.min(characters.length, chatLimit)} / ${chatLimit}`;
}

messageInput.addEventListener('input', event => {
  if (!event.isComposing) updateMessageCount();
});
messageInput.addEventListener('compositionend', updateMessageCount);
byId('chat-form').addEventListener('submit', event => {
  event.preventDefault();
  if (messageInput.disabled || !messageInput.value.trim()) return;
  const sent = room.say(messageInput.value);
  const chatStatus = byId('chat-status');
  chatStatus.hidden = sent;
  chatStatus.textContent = sent ? '' : 'The connection is busy. Try sending again.';
  if (sent) {
    messageInput.value = '';
    updateMessageCount();
  }
});

function clearInvite() {
  inviteId = undefined;
  byId('offer').hidden = true;
  byId('invite-code').value = '';
  byId('discord-invite-fallback').value = '';
  byId('discord-invite-fallback').hidden = true;
  byId('reply-in').value = '';
  byId('reply-in').readOnly = false;
  byId('accept').disabled = false;
  byId('cancel-invite').disabled = false;
  byId('cancel-invite').textContent = 'Cancel invite';
  byId('invite').disabled = false;
}

function readJoinDraft() {
  try {
    const draft = JSON.parse(sessionStorage.getItem(joinDraftKey));
    if (typeof draft?.invite === 'string' && draft.invite.trim()) return draft;
  } catch {
    // The browser may disallow tab storage.
  }
  return null;
}

function saveJoinDraft(draft) {
  try {
    if (draft) sessionStorage.setItem(joinDraftKey, JSON.stringify(draft));
    else sessionStorage.removeItem(joinDraftKey);
  } catch {
    // Joining still works while the original page is running.
  }
}

function reset(message, draft = null) {
  room?.close();
  saveJoinDraft(draft);
  if (muteDialog.open) muteDialog.close();
  if (editChatDialog.open) editChatDialog.close();
  profileStatus.textContent = '';
  destination = undefined;
  poses.clear();
  bubbles.clear();
  chatLog.replaceChildren();
  chatRows.clear();
  updateUnread(0);
  byId('chat-empty').hidden = false;
  byId('chat-status').hidden = true;
  messageInput.value = '';
  updateMessageCount();
  const local = { id: 'local', name: cleanName(nameInput.value) || 'Traveler', color: colors[0], avatar: playerAvatar, x: width / 2, y: height / 2 };
  room = new Room(local, joined => {
    if (joined && mode === 'join') {
      saveJoinDraft(null);
      setMode('guest');
      setStatus('Connected to the room.');
    } else if (joined && mode === 'host') {
      if (room.players.has(inviteId)) clearInvite();
      setStatus('Guest connected. Create another invite to add a friend.');
    }
    renderRoster();
  }, (lostHost, id, wasPlaying, reason) => {
    if (lostHost) {
      if (reason === 'kicked') reset('The host removed you from the room.');
      else if (!wasPlaying && mode === 'join') {
        recoverJoin({
          invite: byId('offer-in').value,
          replyGenerated: Boolean(byId('reply-code').value),
        }, 'The connection attempt ended.');
      } else reset('The connection to the host ended.');
      return;
    }
    if (id === inviteId) clearInvite();
    setStatus(wasPlaying ? 'A guest left the room.' : 'The browser could not connect. Ask your guest to return to the game, then create a fresh invite.');
    renderRoster();
  }, showChat, updateAmbience, showMute);
  clearInvite();
  byId('offer-in').value = '';
  byId('offer-in').readOnly = false;
  byId('reply-code').value = '';
  byId('browser-invite-fallback').value = '';
  byId('browser-invite-fallback').hidden = true;
  byId('answer').hidden = true;
  byId('reply').hidden = false;
  byId('reply').textContent = 'Generate reply';
  byId('reply').disabled = false;
  setMode('solo');
  showMute(0);
  setStatus(message);
  renderRoster();
}

function showJoin(invite = '', fromLink = false) {
  byId('offer-in').value = invite;
  byId('offer-entry').hidden = fromLink;
  byId('browser-invite-fallback').value = fromLink ? inviteUrl(invite) : '';
  byId('browser-invite-fallback').hidden = true;
  setMode('join');
  setStatus(invite ? 'Choose a name and avatar, then generate a reply.' : 'Paste an invite link or code from the host to join.');
}

function recoverJoin(draft, message) {
  reset(message, draft);
  showJoin(draft.invite);
  if (draft.replyGenerated) {
    byId('reply').textContent = 'Generate new reply';
    setStatus(`${message} The previous reply won’t reconnect. If your host already entered it, ask them for a fresh invite and paste it here. Otherwise, generate a new reply for this invite.`);
  } else {
    setStatus(`${message} Your invite is still here. Generate a reply when you’re ready.`);
  }
}

function inviteUrl(token) {
  const url = new URL(location.href);
  url.search = '?multiplayer=0';
  url.hash = /^[Ii]\./.test(token) ? token : new URLSearchParams({ invite: token }).toString();
  return url.href;
}

function parseRoomLink(value) {
  const text = value.trim();
  if (roomIdPattern.test(text)) return text;
  try {
    const url = new URL(text);
    const id = new URLSearchParams(url.hash.slice(1)).get('room');
    if (url.origin === location.origin && roomIdPattern.test(id ?? '')) return id;
  } catch {
    // The field accepts either an invite URL or a room ID.
  }
}

function currentRoomLink(id) {
  const url = new URL(location.href);
  url.search = '';
  url.hash = id ? `room=${id}` : '';
  return url.href;
}

function readSocketSession() {
  try {
    return JSON.parse(sessionStorage.getItem(socketSessionKey));
  } catch {
    return null;
  }
}

function storeSocketSession(session) {
  try {
    if (session) sessionStorage.setItem(socketSessionKey, JSON.stringify(session));
    else sessionStorage.removeItem(socketSessionKey);
  } catch {
    // The room still works while the current page is running.
  }
}

function finishSocketSession(message) {
  storeSocketSession(null);
  history.replaceState(null, '', currentRoomLink());
  reset(message);
}

function showSocketJoin() {
  byId('socket-link-in').value = '';
  byId('socket-link-entry').hidden = false;
  setMode('join');
  setStatus('Paste the room link from your host.');
}

function connectSocketRoom(session) {
  storeSocketSession(session);
  const link = currentRoomLink(session.id);
  history.replaceState(null, '', link);
  byId('room-link').value = link;
  byId('socket-link-in').value = session.id;
  byId('socket-link-entry').hidden = true;
  const networkRoom = new SocketRoom(room.local, {
    change(joined) {
      if (joined) {
        destination = undefined;
        storeSocketSession(session);
        setMode(networkRoom.isHost ? 'host' : 'guest');
        setStatus(networkRoom.isHost ? 'Room open. Share the invite link with your friends.' : 'Connected to the room.');
      }
      renderRoster();
    },
    status(message, ended) {
      if (ended) finishSocketSession(message);
      else setStatus(message);
    },
    chat: showChat,
    ambience: updateAmbience,
    mute: showMute,
    reviseChat,
    profile(player) {
      saveProfile(player.name, player.avatar);
      profileStatus.textContent = 'Profile updated in this room.';
    },
    replaceChat(entries) {
      chatLog.replaceChildren();
      chatRows.clear();
      if (editChatDialog.open) editChatDialog.close();
      bubbles.clear();
      byId('chat-empty').hidden = Boolean(entries.length);
      if (entries.length) showChat(entries, true);
      chatHistory.scrollTop = chatHistory.scrollHeight;
    },
  });
  room.close();
  room = networkRoom;
  setMode('join');
  setStatus(session.resume ? 'Returning to the room…' : session.create ? 'Opening your room…' : 'Joining the room…');
  room.connect(socketEndpoint, session);
}

byId('socket-join').addEventListener('submit', event => {
  event.preventDefault();
  if (!socketEndpoint || room instanceof SocketRoom) return;
  const id = parseRoomLink(byId('socket-link-in').value);
  if (!id) {
    setStatus('Paste a Planet IH room link.');
    return;
  }
  connectSocketRoom({ id, token: crypto.randomUUID(), create: false });
});

const shareRoomLink = byId('share-room-link');
shareRoomLink.hidden = typeof navigator.share !== 'function';
shareRoomLink.addEventListener('click', async () => {
  try {
    await navigator.share({ url: byId('room-link').value });
  } catch (error) {
    if (error.name !== 'AbortError' && mode === 'host') setStatus('Use Copy room link to send the invite.');
  }
});

nameInput.addEventListener('input', () => {
  if (room instanceof SocketRoom) {
    profileStatus.textContent = '';
    return;
  }
  const requested = cleanName(nameInput.value) || 'Traveler';
  const guestNames = new Set([...room.players.values()].filter(player => player !== room.local).map(player => player.name.toLowerCase()));
  if (guestNames.has(requested.toLowerCase())) {
    setStatus('That display name is already in use.');
    return;
  }
  room.local.name = requested;
  saveProfile();
  renderRoster();
});
applyProfile.addEventListener('click', () => {
  const name = cleanName(nameInput.value) || 'Traveler';
  if (name === room.local.name && sameAvatar(playerAvatar, room.local.avatar)) {
    profileStatus.textContent = 'Your room profile is up to date.';
  } else if (room.updateProfile(name, playerAvatar)) {
    profileStatus.textContent = 'Updating profile…';
  } else {
    profileStatus.textContent = 'Reconnect to the room and try again.';
  }
});
byId('host').addEventListener('click', () => {
  if (usesWebSockets) {
    if (socketEndpoint) connectSocketRoom({ id: crypto.randomUUID(), token: crypto.randomUUID(), create: true });
    return;
  }
  setMode('host');
  setStatus(`Create a separate invite for each friend. Up to ${capacity} players can share the field.`);
});
byId('join').addEventListener('click', () => usesWebSockets ? showSocketJoin() : showJoin());
byId('leave').addEventListener('click', () => {
  if (!usesWebSockets) {
    reset('Play solo or invite friends to share the field.');
  } else if (mode === 'host') {
    if (!room.end()) setStatus('Waiting to reconnect before closing the room.');
  } else {
    finishSocketSession('Play solo or invite friends to share the field.');
  }
});

byId('invite').addEventListener('click', async () => {
  const activeRoom = room;
  byId('invite').disabled = true;
  setStatus('Preparing your invite. This can take a few seconds.');
  try {
    const { id, token } = await activeRoom.offer();
    if (activeRoom !== room) return;
    inviteId = id;
    byId('invite-code').value = inviteUrl(token);
    byId('discord-invite-fallback').value = '```\n' + token + '\n```';
    byId('offer').hidden = false;
    setStatus('Send the invite in a private chat and ask your friend to send back their reply code.');
  } catch (error) {
    if (activeRoom !== room) return;
    clearInvite();
    setStatus(error.message);
  }
});

byId('cancel-invite').addEventListener('click', () => {
  const peer = room.guests.get(inviteId);
  if (peer) room.drop(peer);
  clearInvite();
  setStatus('Invite canceled.');
});

byId('accept').addEventListener('click', async () => {
  const activeRoom = room;
  const id = inviteId;
  byId('accept').disabled = true;
  byId('cancel-invite').disabled = true;
  try {
    await activeRoom.accept(id, byId('reply-in').value);
    if (room !== activeRoom || inviteId !== id) return;
    byId('reply-in').readOnly = true;
    byId('cancel-invite').disabled = false;
    byId('cancel-invite').textContent = 'Cancel connection';
    setStatus('Connecting. Ask your friend to return to the game tab after sending their reply.');
  } catch (error) {
    if (room !== activeRoom || inviteId !== id) return;
    byId('accept').disabled = false;
    byId('cancel-invite').disabled = false;
    setStatus(error.message);
  }
});

byId('reply').addEventListener('click', async () => {
  const activeRoom = room;
  const invite = byId('offer-in').value.trim();
  if (!invite) {
    setStatus('Paste the host’s invite link or code before generating a reply.');
    return;
  }
  nameInput.blur();
  byId('offer-in').blur();
  byId('reply').disabled = true;
  byId('offer-in').readOnly = true;
  byId('reply').textContent = 'Generating reply…';
  setMode('join');
  saveJoinDraft({ invite, replyGenerated: false });
  setStatus('Preparing your reply. This can take a few seconds.');
  try {
    const token = await activeRoom.answer(invite);
    if (room !== activeRoom || mode !== 'join') return;
    byId('reply-code').value = token;
    saveJoinDraft({ invite, replyGenerated: true });
    byId('answer').hidden = false;
    byId('reply').hidden = true;
    setStatus('Send the reply to the host, then return here and wait for them to connect you.');
  } catch (error) {
    if (room !== activeRoom) return;
    saveJoinDraft(null);
    byId('reply').disabled = false;
    byId('offer-in').readOnly = false;
    setMode('join');
    setStatus(error.message);
  } finally {
    if (activeRoom === room) byId('reply').textContent = 'Generate reply';
  }
});

shareReply.hidden = typeof navigator.share !== 'function';
shareReply.addEventListener('click', async () => {
  const activeRoom = room;
  try {
    await navigator.share({ text: byId('reply-code').value });
    if (room === activeRoom && mode === 'join') setStatus('Return to this tab and wait for the host to connect you.');
  } catch (error) {
    if (error.name !== 'AbortError' && room === activeRoom && mode === 'join') {
      setStatus('Sharing is unavailable. Use Copy reply code to send it to the host.');
    }
  }
});

for (const [buttonId, fieldId] of [
  ['copy-room-link', 'room-link'],
  ['copy-invite', 'invite-code'], ['discord-invite', 'discord-invite-fallback'],
  ['copy-browser-invite', 'browser-invite-fallback'],
  ['copy-reply', 'reply-code'], ['discord-reply', 'reply-code'],
]) {
  byId(buttonId).addEventListener('click', async () => {
    const field = byId(fieldId);
    let text = field.value;
    if (buttonId === 'discord-reply') text = '```\n' + text + '\n```';
    try {
      await navigator.clipboard.writeText(text);
      const messages = {
        'copy-room-link': 'Room link copied. Send it to your friends.',
        'copy-invite': 'Invite link copied. Send it to one friend.',
        'discord-invite': 'Invite code copied. Your friend can copy it from Discord and paste it under Join room in their browser.',
        'copy-browser-invite': 'Invite copied. Paste it into your browser’s address bar.',
      };
      setStatus(messages[buttonId] ?? 'Reply copied. Send it to the host, then come back to this tab.');
    } catch {
      field.hidden = false;
      field.focus();
      field.select();
      setStatus('Text selected. Use your browser’s copy command.');
    }
  });
}

addEventListener('keydown', event => {
  const key = event.key.toLowerCase();
  if (!Object.hasOwn(directions, key) || event.target.closest('input, textarea, select, dialog, #chat-history, [contenteditable]') || event.metaKey || event.ctrlKey || event.altKey) return;
  event.preventDefault();
  keys.add(key);
  destination = undefined;
});
addEventListener('keyup', event => keys.delete(event.key.toLowerCase()));
canvas.addEventListener('click', event => {
  const bounds = canvas.getBoundingClientRect();
  destination = position((event.clientX - bounds.left) * width / bounds.width, (event.clientY - bounds.top) * height / bounds.height);
});
addEventListener('blur', () => keys.clear());
addEventListener('pagehide', event => {
  audio.setTrack('none');
  if (room instanceof SocketRoom) room.suspend();
  else if (!event.persisted) room.close();
});
addEventListener('pageshow', event => {
  if (event.persisted) updateAmbience(room.ambience);
  if (room instanceof SocketRoom) room.probe();
});
addEventListener('online', () => {
  if (room instanceof SocketRoom) room.probe();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && room instanceof SocketRoom) room.probe();
});

function move(active, seconds) {
  const { x, y } = room.local;
  const dx = destination ? destination.x - x : Number(active.has('right')) - Number(active.has('left'));
  const dy = destination ? destination.y - y : Number(active.has('down')) - Number(active.has('up'));
  const length = Math.hypot(dx, dy);
  const step = 185 * seconds;
  if (destination && length <= step) {
    Object.assign(room.local, destination);
    destination = undefined;
    return;
  }
  if (!dx && !dy) return;
  const distance = step / length;
  Object.assign(room.local, position(x + dx * distance, y + dy * distance));
}

function placeLabel(x, bounds, labelWidth, labelHeight, occupied, rows, spacing = labelHeight + 4) {
  const centerX = Math.max(labelWidth / 2 + 5, Math.min(width - labelWidth / 2 - 5, x));
  const left = centerX - labelWidth / 2;
  const right = left + labelWidth;
  for (let row = 0; row < rows; row++) {
    const offset = Math.floor(row / 2) * spacing;
    const top = row % 2 === 0 ? bounds.top - 4 - labelHeight - offset : bounds.bottom + 5 + offset;
    const bottom = top + labelHeight;
    if (top < 5 || bottom > height - 5 || occupied.some(box => left < box.right && right > box.left && top < box.bottom && bottom > box.top)) continue;
    const box = { left, right, top, bottom, centerX };
    occupied.push(box);
    return box;
  }
}

function wrapMessage(text, maxWidth) {
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (context.measureText(next).width <= maxWidth) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    line = '';
    for (const char of word) {
      if (line && context.measureText(line + char).width > maxWidth) {
        lines.push(line);
        line = '';
      }
      line += char;
    }
  }
  if (line) lines.push(line);
  if (lines.length > 4) {
    lines.length = 4;
    const last = Array.from(lines[3]);
    while (last.length && context.measureText(last.join('') + '…').width > maxWidth) last.pop();
    lines[3] = last.join('').trimEnd() + '…';
  }
  return lines;
}

function drawOverlays(players, fontSize, now) {
  const bounds = new Map(players.map(player => [player.id, avatarBounds(player)]));
  const occupied = [...bounds.values()];
  const labelHeight = fontSize + 7;
  context.font = `bold ${fontSize}px system-ui, sans-serif`;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  if (!hideNames.checked) {
    for (const { x, id, name } of players) {
      const labelWidth = context.measureText(name).width + 16;
      const box = placeLabel(x, bounds.get(id), labelWidth, labelHeight, occupied, players.length * 2);
      if (!box) continue;
      context.fillStyle = '#2b1c14';
      context.fillRect(box.left, box.top, labelWidth, labelHeight);
      context.fillStyle = '#fff1db';
      context.fillText(name, box.centerX, box.top + labelHeight / 2);
    }
  }

  context.font = `${fontSize}px system-ui, sans-serif`;
  const lineHeight = fontSize + 6;
  for (const [id, bubble] of bubbles) {
    if (bubble.expires <= now) {
      bubbles.delete(id);
      continue;
    }
    const player = players.find(entry => entry.id === id);
    if (!player) continue;
    if (bubble.fontSize !== fontSize) {
      bubble.fontSize = fontSize;
      bubble.lines = wrapMessage(bubble.text, 340);
      bubble.width = Math.max(...bubble.lines.map(line => context.measureText(line).width)) + 28;
    }
    const bubbleHeight = bubble.lines.length * lineHeight + 15;
    const box = placeLabel(player.x, bounds.get(id), bubble.width, bubbleHeight, occupied, 48, 12);
    if (!box) continue;
    const above = box.bottom < player.y;
    const edge = above ? box.bottom : box.top;
    const tailX = Math.max(box.left + 15, Math.min(box.right - 15, player.x));
    context.fillStyle = '#fff1d9';
    context.beginPath();
    context.roundRect(box.left, box.top, bubble.width, bubbleHeight, 8);
    context.fill();
    context.beginPath();
    context.moveTo(tailX - 7, edge);
    context.lineTo(tailX, edge + (above ? 8 : -8));
    context.lineTo(tailX + 7, edge);
    context.fill();
    context.fillStyle = '#261810';
    bubble.lines.forEach((line, index) => context.fillText(line, box.centerX, box.top + 7 + (index + 0.5) * lineHeight));
  }
}

const savedJoin = usesWebSockets ? null : readJoinDraft();
if (savedJoin) recoverJoin(savedJoin, 'The browser reloaded the game.');
else reset('Play solo or invite friends to share the field.');
function openInviteFromUrl() {
  const fragment = location.hash.slice(1);
  const incoming = /^[Ii]\./.test(fragment) ? fragment : new URLSearchParams(fragment).get('invite');
  if (usesWebSockets) {
    if (incoming && !(room instanceof SocketRoom)) {
      location.replace(inviteUrl(incoming));
      return;
    }
    if (!socketEndpoint) {
      byId('choices').hidden = true;
      setStatus('Multiplayer is unavailable.');
      return;
    }
    if (room instanceof SocketRoom) {
      history.replaceState(null, '', currentRoomLink(room.session.id));
      return;
    }
    const id = parseRoomLink(location.href);
    if (!id) return;
    const saved = readSocketSession();
    if (saved?.id === id && roomIdPattern.test(saved.token ?? '')) connectSocketRoom(saved);
    else connectSocketRoom({ id, token: crypto.randomUUID(), create: false });
    return;
  }
  if (!incoming) return;
  history.replaceState(null, '', location.pathname + location.search);
  if (mode === 'solo' || (mode === 'join' && !byId('reply').disabled)) {
    saveJoinDraft({ invite: incoming, replyGenerated: false });
    showJoin(incoming, true);
  }
  else setStatus('Open this invite in a new tab or leave the current room first.');
}
openInviteFromUrl();
addEventListener('hashchange', openInviteFromUrl);
let labelSize = 19;
new ResizeObserver(([entry]) => {
  labelSize = Math.max(19, Math.min(32, Math.round(13 * width / entry.contentRect.width)));
}).observe(canvas);
let lastFrame = performance.now();
function frame(now) {
  move(new Set(Array.from(keys, key => directions[key])), Math.min(0.05, Math.max(0, (now - lastFrame) / 1000)));
  lastFrame = now;
  context.clearRect(0, 0, width, height);
  const players = room.displayPlayers(now).sort((a, b) => a.y - b.y);
  const currentPoses = new Map();
  for (const { id, avatar, color, x, y } of players) {
    const pose = walkPose(avatar, poses.get(id), x, y, now);
    currentPoses.set(id, pose);
    drawAvatar(context, avatar, color, x, y, pose.direction, pose.phase);
  }
  poses = currentPoses;
  drawOverlays(players, labelSize, now);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
setInterval(() => room.tick(), usesWebSockets ? 100 : 65);
