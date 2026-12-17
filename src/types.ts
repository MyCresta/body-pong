export type GameMode = 'duel' | 'volley';
export type DuelControlStyle = 'hand' | 'squat';
export type PlayerCount = 1 | 2;
export type InputSource = 'webcam' | 'keyboard';

export interface Vec2 {
  x: number;
  y: number;
}

export interface HandSwatter {
  x: number; // mirrored normalized [0..1]
  y: number; // normalized [0..1]
  vx: number; // normalized/sec
  vy: number; // normalized/sec
  active: boolean;
}

export interface TrackedPlayer {
  id: 0 | 1; // 0 = Left (P1 Cyan), 1 = Right (P2 Magenta)
  detected: boolean;
  lastSeenMs: number;

  // Classic Duel Pong normalized paddle Y [0.06 .. 0.94] + vertical velocity
  paddleY: number;
  paddleVy: number;

  // Smash Volley court position (clamped to player's half of court) + velocity
  volleyX: number;
  volleyY: number;
  volleyVx: number;
  volleyVy: number;

  // Active hand swatters for Smash Volley
  hands: [HandSwatter, HandSwatter];

  // Hands-free overhead ready hold [0..1]
  handRaised: boolean;
  readyCharge: number;

  // Mirrored skeleton keypoints for PiP overlay
  skeleton: Array<{ x: number; y: number }>;
  activeHandTip: Vec2 | null;
}

export interface DuoTrackerState {
  source: InputSource;
  cameraActive: boolean;
  ready: boolean;
  delegate: 'GPU' | 'CPU';
  playersDetected: number;
  players: [TrackedPlayer, TrackedPlayer];
  error: string | null;
  statusText: string;
}
