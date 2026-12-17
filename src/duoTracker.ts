import {
  FilesetResolver,
  PoseLandmarker,
  type NormalizedLandmark,
} from '@mediapipe/tasks-vision';
import {
  type DuelControlStyle,
  type DuoTrackerState,
  type HandSwatter,
  type InputSource,
  type TrackedPlayer,
} from './types';
import { PlayerLock, validPose, visible } from './playerLock';

const LM = {
  NOSE: 0,
  LEFT_SHOULDER: 11,
  RIGHT_SHOULDER: 12,
  LEFT_ELBOW: 13,
  RIGHT_ELBOW: 14,
  LEFT_WRIST: 15,
  RIGHT_WRIST: 16,
  LEFT_INDEX: 19,
  RIGHT_INDEX: 20,
  LEFT_HIP: 23,
  RIGHT_HIP: 24,
} as const;

export const PIP_SKELETON_INDICES = [
  LM.NOSE,
  LM.LEFT_SHOULDER,
  LM.RIGHT_SHOULDER,
  LM.LEFT_ELBOW,
  LM.RIGHT_ELBOW,
  LM.LEFT_WRIST,
  LM.RIGHT_WRIST,
  LM.LEFT_HIP,
  LM.RIGHT_HIP,
] as const;

const DROPOUT_GRACE_MS = 240;

interface PaddleBaseline {
  shoulderY: number;
  width: number;
  initialized: boolean;
}

export class DuoPoseTracker {
  private models: PoseLandmarker[] = [];
  private readonly crop = document.createElement('canvas').getContext('2d')!;
  private readonly paddleTargets = [0.5, 0.5];
  private readonly lastWristMs = [0, 0];
  private readonly player = new PlayerLock();
  private videoEl: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private initializing = false;
  private activeDelegate: 'GPU' | 'CPU' = 'GPU';
  private lastVideoTime = -1;
  private lastInferMs = 0;
  private hasNewVideoFrame = false;
  private vfcHandle: number | null = null;
  private slowGpuFrames = 0;
  private lastTs = 0;
  private consecutiveErrors = 0;

  private source: InputSource = 'webcam';
  private duelControl: DuelControlStyle = 'hand';

  private paddleBaselines: [PaddleBaseline, PaddleBaseline] = [
    { shoulderY: 0.44, width: 0, initialized: false },
    { shoulderY: 0.44, width: 0, initialized: false },
  ];

  // Keyboard fallback state
  private keys = new Set<string>();

  private state: DuoTrackerState;

  constructor() {
    this.state = {
      source: 'webcam',
      cameraActive: false,
      ready: false,
      delegate: 'GPU',
      playersDetected: 0,
      players: [this.createPlayer(0), this.createPlayer(1)],
      error: null,
      statusText: 'Enable webcam for 2P body tracking — or play with W/S & Arrow keys!',
    };

    window.addEventListener('keydown', (e) => {
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', ' '].includes(e.key)) {
        e.preventDefault();
      }
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });
    window.addEventListener('blur', () => {
      this.keys.clear();
    });
  }

  private createHand(): HandSwatter {
    return { x: 0.5, y: 0.5, vx: 0, vy: 0, active: false };
  }

  private createPlayer(id: 0 | 1): TrackedPlayer {
    return {
      id,
      detected: false,
      lastSeenMs: 0,
      paddleY: 0.5,
      paddleVy: 0,
      volleyX: id === 0 ? 0.25 : 0.75,
      volleyY: 0.72,
      volleyVx: 0,
      volleyVy: 0,
      hands: [this.createHand(), this.createHand()],
      handRaised: false,
      readyCharge: 0,
      skeleton: [],
      activeHandTip: null,
    };
  }

  public getState(): DuoTrackerState {
    return this.state;
  }

  public setDuelControl(style: DuelControlStyle): void {
    if (style !== this.duelControl) this.recalibrateSquat();
    this.duelControl = style;
  }

  public recalibrateSquat(): void {
    this.paddleBaselines[0].initialized = false;
    this.paddleBaselines[1].initialized = false;
  }

  public setSource(source: InputSource): void {
    this.source = source;
    this.state.source = source;
    if (source === 'keyboard') {
      this.state.ready = true;
      this.state.statusText = 'Keyboard Mode: P1 W/S/A/D • P2 Arrow Keys';
    }
  }

  public resetReadyCharges(): void {
    this.state.players[0].readyCharge = 0;
    this.state.players[1].readyCharge = 0;
  }

  private async ensureModelLoaded(playerCount: 1 | 2, forceCpu = false): Promise<void> {
    if ((this.models.length === playerCount && !forceCpu) || this.initializing) return;
    this.initializing = true;
    this.state.statusText = forceCpu
      ? 'Switching to fast WASM SIMD mode...'
      : 'Loading 2-Player Pose AI...';

    try {
      const base = import.meta.env.BASE_URL;
      const vision = await FilesetResolver.forVisionTasks(`${base}wasm`);
      const build = async (delegate: 'GPU' | 'CPU') => {
        const create = () => PoseLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: `${base}models/pose_landmarker_lite.task`,
            delegate,
          },
          runningMode: 'VIDEO',
          numPoses: playerCount === 1 ? 2 : 1,
          minPoseDetectionConfidence: 0.32,
          minPosePresenceConfidence: 0.45,
          minTrackingConfidence: 0.45,
        });
        const models = [await create()];
        try {
          if (playerCount === 2) models.push(await create());
        } catch (error) {
          models[0].close();
          throw error;
        }
        this.activeDelegate = this.state.delegate = delegate;
        return models;
      };

      let next: PoseLandmarker[];
      const isFirefox = /firefox/i.test(navigator.userAgent);
      if (forceCpu || isFirefox) {
        next = await build('CPU');
      } else {
        try {
          next = await build('GPU');
        } catch {
          next = await build('CPU');
        }
      }

      for (const model of this.models) model.close();
      this.models = next;
      this.player.reset();
      this.recalibrateSquat();
      this.consecutiveErrors = 0;
      this.slowGpuFrames = 0;
      this.state.ready = true;
      this.state.error = null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.state.error = `Pose AI load failed: ${msg}`;
      this.state.statusText = this.state.error;
      throw err;
    } finally {
      this.initializing = false;
    }
  }

  public async startWebcam(videoEl: HTMLVideoElement, playerCount: 1 | 2): Promise<boolean> {
    this.videoEl = videoEl;
    this.source = 'webcam';
    this.state.source = 'webcam';
    this.state.error = null;
    this.state.statusText = 'Requesting webcam...';

    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('Webcam API unavailable in this browser.');
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 640 },
          height: { ideal: 360 },
          frameRate: { ideal: 30 },
          facingMode: 'user',
        },
        audio: false,
      });

      this.stream = stream;
      videoEl.srcObject = stream;
      videoEl.playsInline = true;
      videoEl.muted = true;
      await videoEl.play();

      // Keep the preview and normalized overlay in the same camera coordinates.
      videoEl.parentElement!.style.aspectRatio = `${videoEl.videoWidth} / ${videoEl.videoHeight}`;

      this.startVideoFramePump(videoEl);
      this.crop.canvas.width = Math.floor(videoEl.videoWidth / 2);
      this.crop.canvas.height = videoEl.videoHeight;
      await this.ensureModelLoaded(playerCount);
      this.state.cameraActive = true;
      this.recalibrateSquat();
      this.state.statusText =
        this.activeDelegate === 'CPU'
          ? '2P Camera Live (WASM SIMD)! Stand on Left & Right halves!'
          : '2P Camera Live! Stand on Left (P1) & Right (P2) halves!';
      return true;
    } catch (err) {
      this.stopWebcam();
      const msg = err instanceof Error ? err.message : String(err);
      this.state.error = msg;
      this.state.statusText = `Camera unavailable: ${msg}`;
      return false;
    }
  }

  private startVideoFramePump(videoEl: HTMLVideoElement): void {
    this.stopVideoFramePump();
    this.player.reset();
    this.lastVideoTime = -1;
    this.lastInferMs = 0;
    this.hasNewVideoFrame = false;
    const vAny = videoEl as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number;
    };
    if (typeof vAny.requestVideoFrameCallback === 'function') {
      const onFrame = () => {
        this.hasNewVideoFrame = true;
        if (this.videoEl === videoEl && this.stream) {
          this.vfcHandle = vAny.requestVideoFrameCallback!(onFrame);
        }
      };
      this.vfcHandle = vAny.requestVideoFrameCallback(onFrame);
    }
  }

  private stopVideoFramePump(): void {
    if (this.vfcHandle !== null && this.videoEl) {
      const vAny = this.videoEl as HTMLVideoElement & {
        cancelVideoFrameCallback?: (handle: number) => void;
      };
      if (typeof vAny.cancelVideoFrameCallback === 'function') {
        try {
          vAny.cancelVideoFrameCallback(this.vfcHandle);
        } catch {
          // ignore
        }
      }
    }
    this.vfcHandle = null;
    this.hasNewVideoFrame = false;
  }

  public stopWebcam(): void {
    this.stopVideoFramePump();
    if (this.stream) {
      for (const t of this.stream.getTracks()) t.stop();
      this.stream = null;
    }
    if (this.videoEl) this.videoEl.srcObject = null;
    this.state.cameraActive = false;
    this.state.playersDetected = 0;
    for (const p of this.state.players) {
      p.detected = false;
      p.handRaised = false;
      p.readyCharge = 0;
      p.skeleton = [];
      p.activeHandTip = null;
      p.hands[0].active = false;
      p.hands[1].active = false;
    }
    this.state.statusText = 'Camera off — play with W/S (P1) & Arrows (P2) or enable camera!';
  }

  public update(dt: number, nowMs: number, playerCount: 1 | 2): DuoTrackerState {
    if (this.state.cameraActive && this.models.length !== playerCount && !this.initializing) {
      void this.ensureModelLoaded(playerCount).catch(() => this.stopWebcam());
    }

    // 1. Webcam pose inference
    if (
      this.source === 'webcam' &&
      this.models.length === playerCount &&
      this.videoEl &&
      this.state.cameraActive &&
      this.videoEl.readyState >= 2 &&
      this.videoEl.videoWidth > 0 &&
      this.videoEl.videoHeight > 0
    ) {
      const vTime = this.videoEl.currentTime;
      const usesVfc = this.vfcHandle !== null;
      const shouldInfer = usesVfc
        ? this.hasNewVideoFrame
        : vTime !== this.lastVideoTime;

      if (shouldInfer) {
        this.hasNewVideoFrame = false;
        this.lastVideoTime = vTime;
        // Filters and velocities run on camera time, independent of display refresh.
        const frameDt = Math.min(0.15, (nowMs - this.lastInferMs) / 1000);
        this.lastInferMs = nowMs;
        const ts = Math.max(this.lastTs + 1, Math.floor(nowMs));
        this.lastTs = ts;

        try {
          const t0 = performance.now();
          this.trackPlayers(this.videoEl, ts, frameDt, nowMs, playerCount);
          const inferMs = performance.now() - t0;
          this.consecutiveErrors = 0;

          if (this.activeDelegate === 'GPU') {
            if (inferMs > 140) {
              this.slowGpuFrames += 1;
              if (this.slowGpuFrames >= 25) {
                this.slowGpuFrames = 0;
                void this.ensureModelLoaded(playerCount, true).catch(() => this.stopWebcam());
              }
            } else {
              this.slowGpuFrames = 0;
            }
          }
        } catch (err) {
          this.consecutiveErrors += 1;
          console.warn('DuoPoseTracker error:', err);
          if (this.consecutiveErrors >= 3 && this.activeDelegate === 'GPU') {
            void this.ensureModelLoaded(playerCount, true).catch(() => this.stopWebcam());
          }
        }
      }
    }

    // 2. Dropout grace expiration for webcam slots
    let liveCount = 0;
    for (let i = 0; i < 2; i++) {
      const p = this.state.players[i];
      if (p.detected && (i >= playerCount || nowMs - p.lastSeenMs > DROPOUT_GRACE_MS)) {
        if (i >= playerCount) this.paddleBaselines[i].initialized = false;
        p.detected = false;
        p.handRaised = false;
        p.paddleVy = 0;
        p.volleyVx *= 0.5;
        p.volleyVy *= 0.5;
        p.skeleton = [];
        p.activeHandTip = null;
        p.hands[0].active = false;
        p.hands[1].active = false;
      }
      if (p.detected) {
        liveCount++;
        // Move at display cadence between camera samples. Limit single-frame jumps.
        const delta = this.paddleTargets[i] - p.paddleY;
        const alpha = 1 - Math.exp(-(18 + Math.min(Math.abs(delta) * 90, 20)) * dt);
        const step = clamp(delta * alpha, -dt * 3.8, dt * 3.8);
        p.paddleY += step;
        p.paddleVy = step / dt;
      }
    }
    this.state.playersDetected = liveCount;

    // 3. Keyboard controls (always active when keys pressed, or when camera off!)
    this.applyKeyboardControls(dt);

    // 4. Update overhead ready-charge bars (1.0s hold to start/rematch hands-free)
    for (let i = 0; i < 2; i++) {
      const p = this.state.players[i];
      if (p.detected && p.handRaised && nowMs - p.lastSeenMs < 100) {
        p.readyCharge = Math.min(1, p.readyCharge + dt * 1.15);
      } else {
        p.readyCharge = Math.max(0, p.readyCharge - dt * 1.8);
      }
    }

    if (this.state.cameraActive) {
      if (playerCount === 1) {
        this.state.statusText = this.state.players[0].detected
          ? 'P1 Locked! Raise a hand to serve/rematch!'
          : 'Step into camera view — P1 plays on the Left!';
      } else {
        const p1 = this.state.players[0].detected;
        const p2 = this.state.players[1].detected;
        if (p1 && p2) {
          this.state.statusText = 'BOTH PLAYERS LOCKED! P1 Left • P2 Right';
        } else if (p1) {
          this.state.statusText = 'P1 Locked! Waiting for P2 on Right half...';
        } else if (p2) {
          this.state.statusText = 'P2 Locked! Waiting for P1 on Left half...';
        } else {
          this.state.statusText = 'Stand side-by-side: P1 Left half • P2 Right half!';
        }
      }
    }

    return this.state;
  }

  private trackPlayers(video: HTMLVideoElement, ts: number, dt: number, nowMs: number, count: 1 | 2): void {
    if (count === 1) {
      const poses = this.models[0].detectForVideo(video, ts).landmarks;
      const pose = this.player.select(poses, nowMs);
      if (pose) this.updatePlayerFromPose(this.state.players[0], pose, dt, nowMs, 1);
      return;
    }

    // Each player gets a full detector input and independent tracking history.
    // The preview is mirrored, so P1 comes from the right half of the source.
    const { width, height } = this.crop.canvas;
    for (const p of this.state.players) {
      const half = 1 - p.id;
      this.crop.drawImage(video, half * width, 0, width, height, 0, 0, width, height);
      const [pose] = this.models[p.id].detectForVideo(this.crop.canvas, ts).landmarks;
      if (!pose || !validPose(pose)) continue;
      for (const point of pose) point.x = (half + point.x) / 2;
      this.updatePlayerFromPose(p, pose, dt, nowMs, 2);
    }
  }

  private updatePlayerFromPose(
    p: TrackedPlayer,
    lms: NormalizedLandmark[],
    dt: number,
    nowMs: number,
    playerCount: 1 | 2
  ): void {
    const nose = lms[LM.NOSE];
    const ls = lms[LM.LEFT_SHOULDER];
    const rs = lms[LM.RIGHT_SHOULDER];
    const lw = lms[LM.LEFT_WRIST];
    const rw = lms[LM.RIGHT_WRIST];
    const li = lms[LM.LEFT_INDEX];
    const ri = lms[LM.RIGHT_INDEX];

    const shoulderY = (ls.y + rs.y) * 0.5;
    const shoulderX = 1 - (ls.x + rs.x) * 0.5;
    // Express shoulder span in vertical camera units. Keep the range steady
    // when the player twists, ducks, or the hips move out of frame.
    const aspect = this.videoEl!.videoWidth / this.videoEl!.videoHeight;
    const width = Math.hypot((ls.x - rs.x) * aspect, ls.y - rs.y);
    const base = this.paddleBaselines[p.id];
    if (!base.initialized || nowMs - p.lastSeenMs > 1200) {
      base.shoulderY = shoulderY;
      base.width = width;
      base.initialized = true;
    }
    base.width += (width - base.width) * (1 - Math.exp(-1.5 * dt));
    const shWidth = Math.max(0.08, base.width);

    // 1. Pick active hand for Hand Elevator mode (whichever hand is raised higher / more visible)
    const lwVis = visible(lw);
    const rwVis = visible(rw);
    const lwTipY = visible(li) ? lw.y * 0.45 + li.y * 0.55 : lw.y;
    const lwTipX = 1 - (visible(li) ? lw.x * 0.45 + li.x * 0.55 : lw.x);
    const rwTipY = visible(ri) ? rw.y * 0.45 + ri.y * 0.55 : rw.y;
    const rwTipX = 1 - (visible(ri) ? rw.x * 0.45 + ri.x * 0.55 : rw.x);

    // Drive the paddle with the wrist. Finger visibility can change rapidly
    // mid-swing and must not move the paddle by a whole hand length.
    const useLeft = lwVis && (!rwVis || lw.y < rw.y);
    const wrist = useLeft ? lw : rw;
    let chosenHandTip = visible(wrist) ? { x: 1 - wrist.x, y: wrist.y } : null;
    if (this.duelControl === 'hand') {
      // If the high wrist briefly disappears, don't snap to the resting hand.
      const lostHighHand = p.activeHandTip && wrist.y - p.activeHandTip.y > shWidth * 0.65 &&
        (!lwVis || !rwVis) && nowMs - this.lastWristMs[p.id] < 130;
      if (chosenHandTip && !lostHighHand) {
        this.lastWristMs[p.id] = nowMs;
        const height = (wrist.y - shoulderY) / shWidth;
        this.paddleTargets[p.id] = clamp(0.5 + height / 2.2, 0.06, 0.94);
      } else if (lostHighHand) {
        chosenHandTip = p.activeHandTip;
      }
    } else {
      const travel = Math.max(0.07, shWidth * 0.48);
      const offset = (shoulderY - base.shoulderY) / travel;
      this.paddleTargets[p.id] = clamp(0.5 + offset * 0.46, 0.06, 0.94);
    }

    // 2. Compute Smash Volley court position (body bumper + dual hand swatters!)
    // Map each player's camera half cleanly across their court half (or full left half in 1P mode)
    let normCourtX: number;
    if (playerCount === 1) {
      // Single player can stand centered in webcam [0.20..0.80] -> maps cleanly across Left court [0.05..0.46]!
      const frac = clamp((shoulderX - 0.20) / 0.60, 0, 1);
      normCourtX = 0.05 + frac * 0.41;
    } else if (p.id === 0) {
      // P1 owns webcam Left half [0.12..0.46] -> Left court [0.05..0.46]
      const frac = clamp((shoulderX - 0.12) / 0.34, 0, 1);
      normCourtX = 0.05 + frac * 0.41;
    } else {
      // P2 owns webcam Right half [0.54..0.88] -> Right court [0.54..0.95]
      const frac = clamp((shoulderX - 0.54) / 0.34, 0, 1);
      normCourtX = 0.54 + frac * 0.41;
    }

    // Vertical court body height (jump/duck moves your neon avatar up and down in Smash Volley!)
    const normCourtY = visible(nose) ? clamp(0.5 + (nose.y - 0.36) * 0.82, 0.34, 0.86) : p.volleyY;

    const prevVx = p.volleyX;
    const prevVy = p.volleyY;
    const alphaV = !p.detected ? 1 : 1 - Math.exp(-20 * Math.max(dt, 0.008));
    p.volleyX = prevVx + (normCourtX - prevVx) * alphaV;
    p.volleyY = prevVy + (normCourtY - prevVy) * alphaV;
    p.volleyVx = p.detected ? (p.volleyX - prevVx) / Math.max(dt, 0.008) : 0;
    p.volleyVy = p.detected ? (p.volleyY - prevVy) / Math.max(dt, 0.008) : 0;

    // Update hand swatters in Smash Volley coordinates (anchored relative to player court bumper!)
    const updateSwatter = (slot: HandSwatter, wx: number, wy: number, vis: boolean) => {
      if (!vis || !visible(nose)) {
        slot.active = false;
        return;
      }
      const relX = (wx - shoulderX) * (playerCount === 1 ? 0.85 : 1.05);
      const relY = (wy - nose.y) * 0.88;
      const minX = p.id === 0 ? 0.03 : 0.52;
      const maxX = p.id === 0 ? 0.48 : 0.97;
      const tx = clamp(p.volleyX + relX, minX, maxX);
      const ty = clamp(p.volleyY + relY, 0.14, 0.92);
      const a = !slot.active ? 1 : 0.82;
      const ox = slot.x;
      const oy = slot.y;
      slot.x = ox + (tx - ox) * a;
      slot.y = oy + (ty - oy) * a;
      slot.vx = slot.active ? (slot.x - ox) / Math.max(dt, 0.008) : 0;
      slot.vy = slot.active ? (slot.y - oy) / Math.max(dt, 0.008) : 0;
      slot.active = true;
    };

    updateSwatter(p.hands[0], lwTipX, lwTipY, lwVis);
    updateSwatter(p.hands[1], rwTipX, rwTipY, rwVis);

    // 3. Overhead Hand-Raise detection for hands-free start / rematch
    const raiseThresh = nose.y - shWidth * 0.22;
    p.handRaised =
      visible(nose) && ((lwVis && lwTipY < raiseThresh) || (rwVis && rwTipY < raiseThresh));

    // 4. Save mirrored skeleton & active tip for PiP preview
    p.skeleton = PIP_SKELETON_INDICES.map((idx) => ({
      x: 1 - lms[idx].x,
      y: lms[idx].y,
    }));
    p.activeHandTip = chosenHandTip;

    p.detected = true;
    p.lastSeenMs = nowMs;
  }

  private applyKeyboardControls(dt: number): void {
    const moveSpeed = 1.15;
    // Player 1: W/S/A/D
    const p1 = this.state.players[0];
    const p1Up = this.keys.has('KeyW');
    const p1Down = this.keys.has('KeyS');
    const p1Left = this.keys.has('KeyA');
    const p1Right = this.keys.has('KeyD');
    if (p1Up || p1Down || p1Left || p1Right) {
      const dy = (p1Down ? 1 : 0) - (p1Up ? 1 : 0);
      const dx = (p1Right ? 1 : 0) - (p1Left ? 1 : 0);
      const oldY = p1.paddleY;
      p1.paddleY = clamp(p1.paddleY + dy * moveSpeed * dt, 0.06, 0.94);
      p1.paddleVy = (p1.paddleY - oldY) / Math.max(dt, 0.008);

      const oldVx = p1.volleyX;
      const oldVy = p1.volleyY;
      p1.volleyX = clamp(p1.volleyX + dx * 0.85 * dt, 0.05, 0.46);
      p1.volleyY = clamp(p1.volleyY + dy * 0.85 * dt, 0.34, 0.86);
      p1.volleyVx = (p1.volleyX - oldVx) / Math.max(dt, 0.008);
      p1.volleyVy = (p1.volleyY - oldVy) / Math.max(dt, 0.008);
    }

    // Player 2: Arrow keys
    const p2 = this.state.players[1];
    const p2Up = this.keys.has('ArrowUp');
    const p2Down = this.keys.has('ArrowDown');
    const p2Left = this.keys.has('ArrowLeft');
    const p2Right = this.keys.has('ArrowRight');
    if (p2Up || p2Down || p2Left || p2Right) {
      const dy = (p2Down ? 1 : 0) - (p2Up ? 1 : 0);
      const dx = (p2Right ? 1 : 0) - (p2Left ? 1 : 0);
      const oldY = p2.paddleY;
      p2.paddleY = clamp(p2.paddleY + dy * moveSpeed * dt, 0.06, 0.94);
      p2.paddleVy = (p2.paddleY - oldY) / Math.max(dt, 0.008);

      const oldVx = p2.volleyX;
      const oldVy = p2.volleyY;
      p2.volleyX = clamp(p2.volleyX + dx * 0.85 * dt, 0.54, 0.95);
      p2.volleyY = clamp(p2.volleyY + dy * 0.85 * dt, 0.34, 0.86);
      p2.volleyVx = (p2.volleyX - oldVx) / Math.max(dt, 0.008);
      p2.volleyVy = (p2.volleyY - oldVy) / Math.max(dt, 0.008);
    }
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
