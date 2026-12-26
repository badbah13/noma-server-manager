export interface ServerPreset {
  id: string;
  name: string;
  description: string;
  type: 'vanilla' | 'paper' | 'fabric';
  memoryMb: number;
  difficulty: 'peaceful' | 'easy' | 'normal' | 'hard';
  gamemode: 'survival' | 'creative' | 'adventure' | 'spectator';
  pvp: boolean;
  maxPlayers: number;
}

export const SERVER_PRESETS: ServerPreset[] = [
  { id: 'survival', name: 'Survival SMP', description: 'A friendly survival world with normal difficulty.', type: 'paper', memoryMb: 2048, difficulty: 'normal', gamemode: 'survival', pvp: true, maxPlayers: 20 },
  { id: 'creative', name: 'Creative build', description: 'A creative world for building with cheats-friendly defaults.', type: 'vanilla', memoryMb: 2048, difficulty: 'peaceful', gamemode: 'creative', pvp: false, maxPlayers: 10 },
  { id: 'minigames', name: 'Minigames', description: 'A Paper server tuned for minigames.', type: 'paper', memoryMb: 3072, difficulty: 'easy', gamemode: 'adventure', pvp: true, maxPlayers: 32 },
];

export function listServerPresets(): ServerPreset[] {
  return SERVER_PRESETS.map((p) => ({ ...p }));
}