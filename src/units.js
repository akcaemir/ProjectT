// Unit types: what each one can do in battle. Shared by the game (src/main.js), the Studio and the server
// (chat commands), so a type name means the same thing everywhere.
//   hp: health · dmg: damage per hit · range: attack reach · speed: walking speed · cd: seconds between hits
//   size: drawn size (1 = a soldier) · base: damage per hit to a castle · ranged: shoots arrows
export const UNIT_TYPES = {
  soldier: { label: 'Soldier', hp: 30, dmg: 5, range: 1.1, speed: 2.2, cd: 0.6, size: 1, base: 2.5 },
  archer: { label: 'Archer', hp: 16, dmg: 4, range: 4.5, speed: 2.0, cd: 1.1, size: 0.95, base: 2, ranged: true },
  knight: { label: 'Knight', hp: 75, dmg: 7, range: 1.2, speed: 1.6, cd: 0.8, size: 1.2, base: 3.5 },
  giant: { label: 'Giant', hp: 240, dmg: 16, range: 1.6, speed: 1.05, cd: 1.5, size: 2, base: 14 },
};
export const TYPE_KEYS = Object.keys(UNIT_TYPES);

// What chat commands spawn. The first row is plain !red / !blue; the others are words: !red archer, !blue giant.
// Edited in the panel (Admin → Game rules → Chat commands).
export const DEFAULT_COMMANDS = [
  { word: '', unit: 'soldier', count: 1 },
  { word: 'archer', unit: 'archer', count: 2 },
  { word: 'knight', unit: 'knight', count: 1 },
  { word: 'giant', unit: 'giant', count: 1 },
];
export const MAX_COMMANDS = 12, MAX_SPAWN = 10;
export const WORD_RE = /^[a-z0-9]{2,12}$/;
