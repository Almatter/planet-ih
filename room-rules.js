import { backdrops, tracks } from './ambience.js';

const floor = { left: 140, right: 580, top: 140, bottom: 427 };
export const colors = ['#baf592', '#ffc375', '#74ddf6', '#f995bd', '#c7afff', '#f8e979', '#6ff0ce', '#ff927e'];
export const capacity = colors.length;
export const width = 720;
export const height = 500;
export const chatLimit = 100;
export const historyLimit = 100;
export const maxMuteSeconds = 7 * 24 * 60 * 60;
export const roomIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function sameAvatar(left, right) {
  const keys = Object.keys(left);
  return right && keys.length === Object.keys(right).length && keys.every(key => left[key] === right[key]);
}

export function cleanName(value) {
  return typeof value === 'string' ? Array.from(value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim()).slice(0, 18).join('') : '';
}

export function uniqueName(value, roster) {
  const base = cleanName(value) || 'Traveler';
  const names = new Set(roster.map(player => player.name.toLowerCase()));
  let name = base;
  for (let number = 2; names.has(name.toLowerCase()); number++) {
    name = `${Array.from(base).slice(0, 15).join('')} ${number}`;
  }
  return name;
}

export function position(x, y) {
  return {
    x: Math.max(floor.left, Math.min(floor.right, x)),
    y: Math.max(floor.top, Math.min(floor.bottom, y)),
  };
}

export function chatText(value) {
  return typeof value === 'string' ? Array.from(value.replace(/\p{Cc}/gu, ' ').trim()).slice(0, chatLimit).join('') : '';
}

export function validAmbience(ambience) {
  return typeof ambience?.backdrop === 'string' && typeof ambience.track === 'string' &&
    Object.hasOwn(backdrops, ambience.backdrop) && Object.hasOwn(tracks, ambience.track);
}
