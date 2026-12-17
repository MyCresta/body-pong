import { DuoPoseTracker } from './duoTracker';
import { PongArena, type MatchSummary } from './pongArena';
import { ArcadeSoundFx } from './soundFx';
import {
  type DuelControlStyle,
  type GameMode,
  type PlayerCount,
} from './types';
import './style.css';

type AppPhase = 'menu' | 'playing' | 'gameover';

// Indices inside PIP_SKELETON_INDICES (0=nose, 1=LSh, 2=RSh, 3=LElb, 4=RElb, 5=LWri, 6=RWri, 7=LHip, 8=RHip)
const SKELETON_EDGES: Array<[number, number]> = [
  [1, 2],
  [1, 3],
  [3, 5],
  [2, 4],
  [4, 6],
  [1, 7],
  [2, 8],
  [7, 8],
];

class BodyPongApp {
  private readonly arenaCanvas = document.getElementById('arena-canvas') as HTMLCanvasElement;
  private readonly videoEl = document.getElementById('webcam-video') as HTMLVideoElement;
  private readonly pipCanvas = document.getElementById('pip-canvas') as HTMLCanvasElement;
  private readonly pipCtx = this.pipCanvas.getContext('2d')!;

  private readonly pipPlaceholder = document.getElementById('pip-placeholder')!;
  private readonly pipDot = document.getElementById('pip-dot')!;
  private readonly pipBadge = document.getElementById('pip-badge')!;
  private readonly pipStatus = document.getElementById('pip-status')!;

  private readonly hudP1Score = document.getElementById('hud-p1-score')!;
  private readonly hudP2Score = document.getElementById('hud-p2-score')!;
  private readonly hudP2Label = document.getElementById('hud-p2-label')!;
  private readonly hudRally = document.getElementById('hud-rally')!;

  private readonly btnCamToggle = document.getElementById('btn-cam-toggle') as HTMLButtonElement;
  private readonly btnRecal = document.getElementById('btn-recal') as HTMLButtonElement;
  private readonly btnMenu = document.getElementById('btn-menu') as HTMLButtonElement;
  private readonly btnMute = document.getElementById('btn-mute') as HTMLButtonElement;

  private readonly titleOverlay = document.getElementById('title-overlay')!;
  private readonly controlStyleGroup = document.getElementById('control-style-group')!;
  private readonly gameoverOverlay = document.getElementById('gameover-overlay')!;
  private readonly goWinner = document.getElementById('go-winner')!;
  private readonly goScore = document.getElementById('go-score')!;
  private readonly goRally = document.getElementById('go-rally')!;
  private readonly goSmashes = document.getElementById('go-smashes')!;

  private readonly sfx = new ArcadeSoundFx();
  private readonly tracker = new DuoPoseTracker();
  private readonly arena: PongArena;

  private phase: AppPhase = 'menu';
  private selectedMode: GameMode = 'duel';
  private selectedControl: DuelControlStyle = 'hand';
  private selectedPlayers: PlayerCount = 2;
  private handsFreeCooldown = 0;

  private lastFrameMs = performance.now();

  constructor() {
    this.arena = new PongArena(this.arenaCanvas, this.sfx);
    this.arena.onScoreChanged = () => this.syncScoreHud();
    this.arena.onMatchFinished = (summary) => this.handleMatchFinished(summary);

    this.bindUI();
    this.syncOptionUI();
    requestAnimationFrame(this.loop);
  }

  private bindUI(): void {
    this.btnCamToggle.addEventListener('click', () => {
      void this.toggleCamera();
    });

    this.btnRecal.addEventListener('click', () => {
      this.tracker.recalibrateSquat();
    });

    this.btnMenu.addEventListener('click', () => {
      this.enterMenu();
    });

    this.btnMute.addEventListener('click', () => {
      const muted = this.sfx.toggleMute();
      this.btnMute.textContent = muted ? '🔇' : '🔊';
    });

    document.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.selectedMode = btn.dataset.mode as GameMode;
        this.syncOptionUI();
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-control]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.selectedControl = btn.dataset.control as DuelControlStyle;
        this.tracker.setDuelControl(this.selectedControl);
        this.syncOptionUI();
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-players]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.selectedPlayers = Number(btn.dataset.players) as PlayerCount;
        this.syncOptionUI();
      });
    });

    document.getElementById('btn-start-match')!.addEventListener('click', () => {
      this.startMatch();
    });

    document.getElementById('btn-rematch')!.addEventListener('click', () => {
      this.startMatch();
    });

    document.getElementById('btn-back-modes')!.addEventListener('click', () => {
      this.enterMenu();
    });

    window.addEventListener('keydown', (e) => {
      if ((e.code === 'Space' || e.code === 'Enter') && this.phase !== 'playing') {
        e.preventDefault();
        this.startMatch();
      }
    });
  }

  private syncOptionUI(): void {
    document.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.mode === this.selectedMode);
    });
    document.querySelectorAll<HTMLButtonElement>('[data-control]').forEach((b) => {
      b.classList.toggle('active', b.dataset.control === this.selectedControl);
    });
    document.querySelectorAll<HTMLButtonElement>('[data-players]').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.players) === this.selectedPlayers);
    });

    this.controlStyleGroup.classList.toggle('hidden', this.selectedMode !== 'duel');
    this.btnRecal.classList.toggle(
      'hidden',
      !(this.selectedMode === 'duel' && this.selectedControl === 'squat' && this.tracker.getState().cameraActive)
    );
    this.hudP2Label.textContent = this.selectedPlayers === 1 ? 'NEON BOT' : 'P2 MAGENTA';

    // Keep background preview court synced with mode selection
    if (this.phase !== 'playing') {
      this.arena.mode = this.selectedMode;
      this.arena.playerCount = this.selectedPlayers;
    }
  }

  private async toggleCamera(): Promise<void> {
    if (this.tracker.getState().cameraActive) {
      this.tracker.stopWebcam();
      this.btnCamToggle.textContent = '📷 Enable 2P Camera';
      this.btnCamToggle.classList.remove('hw-on');
      this.btnCamToggle.classList.add('primary');
      this.pipPlaceholder.classList.remove('hidden');
      this.syncOptionUI();
      return;
    }

    this.btnCamToggle.disabled = true;
    this.btnCamToggle.textContent = 'Loading 2P AI...';
    const ok = await this.tracker.startWebcam(this.videoEl, this.selectedPlayers);
    this.btnCamToggle.disabled = false;

    if (ok) {
      this.btnCamToggle.textContent = '🟢 2P Camera: ON';
      this.btnCamToggle.classList.remove('primary');
      this.btnCamToggle.classList.add('hw-on');
      this.pipPlaceholder.classList.add('hidden');
      this.tracker.setDuelControl(this.selectedControl);
    } else {
      this.btnCamToggle.textContent = '📷 Retry Camera';
    }
    this.syncOptionUI();
  }

  private startMatch(): void {
    this.phase = 'playing';
    this.titleOverlay.classList.add('hidden');
    this.gameoverOverlay.classList.add('hidden');
    this.btnMenu.classList.remove('hidden');
    this.tracker.resetReadyCharges();
    this.tracker.setDuelControl(this.selectedControl);
    this.arena.startMatch(this.selectedMode, this.selectedPlayers);
    this.syncOptionUI();
    this.syncScoreHud();
  }

  private enterMenu(): void {
    this.phase = 'menu';
    this.arena.stopMatch();
    this.titleOverlay.classList.remove('hidden');
    this.gameoverOverlay.classList.add('hidden');
    this.btnMenu.classList.add('hidden');
    this.hudRally.classList.add('hidden');
    this.tracker.resetReadyCharges();
    this.syncOptionUI();
  }

  private handleMatchFinished(summary: MatchSummary): void {
    this.phase = 'gameover';
    this.goWinner.textContent =
      summary.winner === 0
        ? 'PLAYER 1 WINS!'
        : this.selectedPlayers === 1
          ? 'NEON BOT WINS!'
          : 'PLAYER 2 WINS!';
    this.goScore.textContent = `${summary.scores[0]} - ${summary.scores[1]}`;
    this.goRally.textContent = `×${summary.bestRally}`;
    this.goSmashes.textContent = String(summary.smashes);
    this.gameoverOverlay.classList.remove('hidden');
    this.handsFreeCooldown = 1.5;
    this.tracker.resetReadyCharges();
  }

  private syncScoreHud(): void {
    this.hudP1Score.textContent = String(this.arena.scores[0]);
    this.hudP2Score.textContent = String(this.arena.scores[1]);
    if (this.arena.rally >= 3) {
      this.hudRally.classList.remove('hidden');
      this.hudRally.textContent = `RALLY ×${this.arena.rally}`;
    } else {
      this.hudRally.classList.add('hidden');
    }
  }

  private drawPiPOverlay(): void {
    const st = this.tracker.getState();
    const w = this.pipCanvas.width;
    const h = this.pipCanvas.height;
    const ctx = this.pipCtx;
    ctx.clearRect(0, 0, w, h);

    this.pipDot.classList.toggle('live', st.playersDetected > 0);
    this.pipStatus.textContent = st.statusText;
    this.pipBadge.classList.toggle('duo', st.playersDetected === 2);

    if (!st.cameraActive) {
      this.pipBadge.textContent = 'KEYBOARD';
      return;
    }

    this.pipBadge.textContent =
      st.playersDetected === 2
        ? '👥 2P LOCKED'
        : st.playersDetected === 1
          ? '👤 1P LOCKED'
          : 'SCANNING';

    // Draw Left / Right Spatial Partition divider in 2P mode!
    if (this.selectedPlayers === 2) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 5]);
      ctx.beginPath();
      ctx.moveTo(w * 0.5, 0);
      ctx.lineTo(w * 0.5, h);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.font = '800 10px Inter, system-ui, sans-serif';
      ctx.fillStyle = 'rgba(34, 211, 238, 0.9)';
      ctx.textAlign = 'left';
      ctx.fillText('P1 ZONE', 8, 14);
      ctx.fillStyle = 'rgba(244, 114, 182, 0.9)';
      ctx.textAlign = 'right';
      ctx.fillText('P2 ZONE', w - 8, 14);
      ctx.restore();
    }

    // Draw tracked player skeletons + active hand orb + ready-charge ring
    st.players.forEach((p, idx) => {
      if (!p.detected || p.skeleton.length === 0) return;
      const color = idx === 0 ? '#22d3ee' : '#f472b6';

      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.5;
      ctx.lineCap = 'round';
      for (const [a, b] of SKELETON_EDGES) {
        const pa = p.skeleton[a];
        const pb = p.skeleton[b];
        if (!pa || !pb) continue;
        ctx.beginPath();
        ctx.moveTo(pa.x * w, pa.y * h);
        ctx.lineTo(pb.x * w, pb.y * h);
        ctx.stroke();
      }

      // Highlight active elevator hand tip
      if (p.activeHandTip) {
        ctx.fillStyle = '#facc15';
        ctx.beginPath();
        ctx.arc(p.activeHandTip.x * w, p.activeHandTip.y * h, 5, 0, Math.PI * 2);
        ctx.fill();
      }

      // Overhead hands-free ready ring when in Menu / GameOver
      if (this.phase !== 'playing' && p.readyCharge > 0.05) {
        const nose = p.skeleton[0];
        const rx = nose.x * w;
        const ry = Math.max(22, nose.y * h - 14);
        ctx.strokeStyle = '#4ade80';
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.arc(rx, ry, 14, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * p.readyCharge);
        ctx.stroke();
      }

      ctx.restore();
    });
  }

  private loop = (nowMs: number): void => {
    requestAnimationFrame(this.loop);

    try {
      const dt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000));
      this.lastFrameMs = nowMs;

      const tState = this.tracker.update(dt, nowMs, this.selectedPlayers);

      // Hands-free overhead raise-hand Start / Rematch (with 1.5s grace after Game Over!)
      this.handsFreeCooldown = Math.max(0, this.handsFreeCooldown - dt);
      if (this.phase !== 'playing' && tState.cameraActive && this.handsFreeCooldown <= 0) {
        const p1 = tState.players[0];
        const p2 = tState.players[1];
        const triggerReady =
          this.selectedPlayers === 1
            ? p1.readyCharge >= 1
            : tState.playersDetected === 2
              ? p1.readyCharge >= 0.85 && p2.readyCharge >= 0.85
              : p1.readyCharge >= 1 || p2.readyCharge >= 1;

        if (triggerReady) {
          this.startMatch();
        }
      }

      this.arena.update(dt, tState.players);
      this.arena.render(tState.players);
      this.drawPiPOverlay();
    } catch (err) {
      console.error('BodyPong frame recovered:', err);
    }
  };
}

new BodyPongApp();
