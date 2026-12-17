import { ArcadeSoundFx } from './soundFx';
import {
  type GameMode,
  type PlayerCount,
  type TrackedPlayer,
} from './types';

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  color: string;
  size: number;
}

interface FloatingText {
  x: number;
  y: number;
  text: string;
  color: string;
  life: number;
  maxLife: number;
  scale: number;
}

interface TrailPt {
  x: number;
  y: number;
}

export interface MatchSummary {
  winner: 0 | 1;
  scores: [number, number];
  bestRally: number;
  smashes: number;
}

const WIN_SCORE = 7;

export class PongArena {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly sfx: ArcadeSoundFx;

  private width = window.innerWidth;
  private height = window.innerHeight;
  private dpr = Math.min(2, window.devicePixelRatio || 1);

  public mode: GameMode = 'duel';
  public playerCount: PlayerCount = 2;
  public active = false;

  public scores: [number, number] = [0, 0];
  public rally = 0;
  public bestRally = 0;
  public smashes = 0;

  // Normalized ball coordinates in [0..1] x [0..1] arena space
  private ball = {
    x: 0.5,
    y: 0.5,
    vx: 0,
    vy: 0,
    spin: 0,
    radiusNorm: 0.017,
    isSmash: false,
  };
  private ballTrail: TrailPt[] = [];

  // Bot smooth state (used for Player 2 when playerCount === 1)
  private botPaddleY = 0.5;
  private botPaddleVy = 0;
  private botVolleyX = 0.76;
  private botVolleyY = 0.72;
  private botVolleyVx = 0;
  private botVolleyVy = 0;
  private botAimError = 0;

  // Juice & Timers
  private serveTimer = 0;
  private serveDir: 1 | -1 = 1;
  private hitStopTimer = 0;
  private shakeTimer = 0;
  private shakeMag = 0;
  private hitFlash: [number, number] = [0, 0];
  private gridScroll = 0;
  private lastBallTouchSide: 0 | 1 | -1 = -1;
  private touchCooldown = 0;

  private particles: Particle[] = [];
  private labels: FloatingText[] = [];

  public onScoreChanged?: () => void;
  public onMatchFinished?: (summary: MatchSummary) => void;

  constructor(canvas: HTMLCanvasElement, sfx: ArcadeSoundFx) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.sfx = sfx;

    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  private resize(): void {
    this.width = Math.max(1, window.innerWidth);
    this.height = Math.max(1, window.innerHeight);
    const rawDpr = Math.min(2, window.devicePixelRatio || 1);
    const maxPixels = 1920 * 1080;
    const pixels = this.width * this.height * rawDpr * rawDpr;
    this.dpr = pixels <= maxPixels ? rawDpr : Math.max(0.5, rawDpr * Math.sqrt(maxPixels / pixels));
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
  }

  public startMatch(mode: GameMode, playerCount: PlayerCount): void {
    this.mode = mode;
    this.playerCount = playerCount;
    this.active = true;
    this.scores = [0, 0];
    this.rally = 0;
    this.bestRally = 0;
    this.smashes = 0;
    this.particles = [];
    this.labels = [];
    this.botPaddleY = 0.5;
    this.botVolleyX = 0.76;
    this.botVolleyY = 0.72;
    this.serveDir = Math.random() < 0.5 ? 1 : -1;
    this.resetServe(this.serveDir);
    this.onScoreChanged?.();
  }

  public stopMatch(): void {
    this.active = false;
  }

  private resetServe(dir: 1 | -1): void {
    this.rally = 0;
    this.ball.spin = 0;
    this.ball.isSmash = false;
    this.ballTrail = [];
    this.lastBallTouchSide = -1;
    this.touchCooldown = 0;
    this.serveDir = dir;
    this.serveTimer = 0.85;
    this.botAimError = (Math.random() - 0.5) * 0.08;

    if (this.mode === 'duel') {
      this.ball.x = 0.5;
      this.ball.y = 0.5;
      this.ball.vx = 0;
      this.ball.vy = 0;
    } else {
      // Smash Volley floaty serve onto receiving side
      this.ball.x = dir > 0 ? 0.28 : 0.72;
      this.ball.y = 0.24;
      this.ball.vx = 0;
      this.ball.vy = 0;
    }
    this.onScoreChanged?.();
  }

  private launchBall(): void {
    this.sfx.playServe();
    if (this.mode === 'duel') {
      const baseSpeed = 0.48;
      const angle = (Math.random() - 0.5) * 0.55;
      this.ball.vx = Math.cos(angle) * baseSpeed * this.serveDir;
      this.ball.vy = Math.sin(angle) * baseSpeed;
    } else {
      // Gentle lob into the serving player's court so they can hit or smash it over!
      this.ball.vx = (Math.random() - 0.5) * 0.08;
      this.ball.vy = -0.14;
    }
  }

  public update(dt: number, players: [TrackedPlayer, TrackedPlayer]): void {
    this.gridScroll = (this.gridScroll + dt * 28) % 64;
    this.hitFlash[0] = Math.max(0, this.hitFlash[0] - dt * 3.8);
    this.hitFlash[1] = Math.max(0, this.hitFlash[1] - dt * 3.8);
    this.shakeTimer = Math.max(0, this.shakeTimer - dt);
    this.touchCooldown = Math.max(0, this.touchCooldown - dt);

    // Update particles & floating labels even during hit-stop
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 0.96;
      p.vy *= 0.96;
    }

    for (let i = this.labels.length - 1; i >= 0; i--) {
      const l = this.labels[i];
      l.life -= dt;
      if (l.life <= 0) {
        this.labels.splice(i, 1);
        continue;
      }
      l.y -= 0.045 * dt;
    }

    // Update Bot AI if 1P mode
    if (this.playerCount === 1) {
      this.updateBot(dt);
    }

    if (!this.active) {
      // Idle attract-mode drift behind menu
      this.ball.x = 0.5 + Math.sin(performance.now() * 0.0014) * 0.25;
      this.ball.y = 0.5 + Math.cos(performance.now() * 0.0021) * 0.2;
      this.pushTrail();
      return;
    }

    if (this.hitStopTimer > 0) {
      this.hitStopTimer -= dt;
      return;
    }

    if (this.serveTimer > 0) {
      this.serveTimer -= dt;
      if (this.serveTimer <= 0) {
        this.launchBall();
      }
      return;
    }

    // Sub-step physics for tunnel-proof collisions on ultra-fast smashes
    const subSteps = 3;
    const subDt = dt / subSteps;
    for (let s = 0; s < subSteps; s++) {
      if (this.mode === 'duel') {
        this.stepDuelPhysics(subDt, players);
      } else {
        this.stepVolleyPhysics(subDt, players);
      }
      if (!this.active || this.serveTimer > 0) break;
    }

    this.pushTrail();
  }

  private pushTrail(): void {
    this.ballTrail.push({ x: this.ball.x, y: this.ball.y });
    const maxLen = this.ball.isSmash ? 24 : 16;
    while (this.ballTrail.length > maxLen) {
      this.ballTrail.shift();
    }
  }

  private updateBot(dt: number): void {
    if (this.mode === 'duel') {
      const target =
        this.ball.vx > 0
          ? clamp(this.ball.y + this.botAimError, 0.1, 0.9)
          : 0.5 + Math.sin(performance.now() * 0.002) * 0.14;
      const oldY = this.botPaddleY;
      const maxSpd = 0.82;
      const diff = target - this.botPaddleY;
      this.botPaddleY += clamp(diff * 7.5, -maxSpd, maxSpd) * dt;
      this.botPaddleVy = (this.botPaddleY - oldY) / Math.max(dt, 0.008);
    } else {
      // Smash Volley bot tracks ball when on right half
      const ballOnRight = this.ball.x > 0.48;
      const targetX = ballOnRight ? clamp(this.ball.x + 0.025, 0.56, 0.93) : 0.75;
      const targetY = ballOnRight && this.ball.y > 0.4 ? clamp(this.ball.y - 0.02, 0.46, 0.84) : 0.76;
      const oldX = this.botVolleyX;
      const oldY = this.botVolleyY;
      this.botVolleyX += clamp((targetX - this.botVolleyX) * 6.5, -0.78, 0.78) * dt;
      this.botVolleyY += clamp((targetY - this.botVolleyY) * 6.5, -0.78, 0.78) * dt;
      this.botVolleyVx = (this.botVolleyX - oldX) / Math.max(dt, 0.008);
      this.botVolleyVy = (this.botVolleyY - oldY) / Math.max(dt, 0.008);
    }
  }

  private getEffectivePaddle(side: 0 | 1, players: [TrackedPlayer, TrackedPlayer]): { y: number; vy: number } {
    if (side === 1 && this.playerCount === 1) {
      return { y: this.botPaddleY, vy: this.botPaddleVy };
    }
    return { y: players[side].paddleY, vy: players[side].paddleVy };
  }

  private stepDuelPhysics(dt: number, players: [TrackedPlayer, TrackedPlayer]): void {
    const b = this.ball;
    const r = b.radiusNorm;

    // Apply subtle Magnus spin curve!
    b.vy += b.spin * dt * 0.65;
    b.spin *= Math.pow(0.45, dt);

    b.x += b.vx * dt;
    b.y += b.vy * dt;

    // Top & bottom neon wall bounces
    const topWall = 0.095;
    const botWall = 0.955;
    if (b.y - r < topWall) {
      b.y = topWall + r;
      b.vy = Math.abs(b.vy);
      this.sfx.playWallBounce();
      this.spawnSparks(b.x, topWall, '#38bdf8', 8);
    } else if (b.y + r > botWall) {
      b.y = botWall - r;
      b.vy = -Math.abs(b.vy);
      this.sfx.playWallBounce();
      this.spawnSparks(b.x, botWall, '#38bdf8', 8);
    }

    // Paddle geometry (generous arcade height for great webcam feel!)
    const padHalfH = 0.115;
    const padHalfW = 0.014;
    const p1X = 0.065;
    const p2X = 0.935;

    const p1 = this.getEffectivePaddle(0, players);
    const p2 = this.getEffectivePaddle(1, players);

    // Check P1 (Left) Paddle collision
    if (
      b.vx < 0 &&
      b.x - r <= p1X + padHalfW &&
      b.x + r >= p1X - padHalfW &&
      Math.abs(b.y - p1.y) <= padHalfH + r * 0.9
    ) {
      this.handleDuelPaddleBounce(0, p1X + padHalfW + r, p1.y, p1.vy, padHalfH);
    }

    // Check P2 (Right) Paddle collision
    if (
      b.vx > 0 &&
      b.x + r >= p2X - padHalfW &&
      b.x - r <= p2X + padHalfW &&
      Math.abs(b.y - p2.y) <= padHalfH + r * 0.9
    ) {
      this.handleDuelPaddleBounce(1, p2X - padHalfW - r, p2.y, p2.vy, padHalfH);
    }

    // Goal scoring
    if (b.x < -0.02) {
      this.awardPoint(1);
    } else if (b.x > 1.02) {
      this.awardPoint(0);
    }
  }

  private handleDuelPaddleBounce(
    side: 0 | 1,
    snapX: number,
    padY: number,
    padVy: number,
    padHalfH: number
  ): void {
    const b = this.ball;
    b.x = snapX;
    this.rally += 1;
    this.bestRally = Math.max(this.bestRally, this.rally);
    this.hitFlash[side] = 1;
    this.botAimError = (Math.random() - 0.5) * 0.085;

    const relHit = clamp((b.y - padY) / padHalfH, -1, 1);
    const maxAngle = 0.92; // ~52 deg max deflection
    const bounceAngle = relHit * maxAngle;

    // Escalate rally speed smoothly + bonus smash boost if moving paddle briskly!
    const isSmash = Math.abs(padVy) > 0.72;
    const baseSpeed = Math.min(1.18, 0.52 + this.rally * 0.042 + (isSmash ? 0.14 : 0));
    const dir = side === 0 ? 1 : -1;

    b.vx = Math.cos(bounceAngle) * baseSpeed * dir;
    b.vy = Math.sin(bounceAngle) * baseSpeed + clamp(padVy * 0.24, -0.3, 0.3);
    b.spin = clamp(padVy * 0.65, -0.85, 0.85);
    b.isSmash = isSmash || this.rally >= 8;

    const color = side === 0 ? '#22d3ee' : '#f472b6';
    this.sfx.playPaddleHit(this.rally, isSmash);
    this.spawnSparks(snapX, b.y, isSmash ? '#facc15' : color, isSmash ? 24 : 14);

    if (isSmash) {
      this.smashes += 1;
      this.hitStopTimer = 0.028;
      this.shakeTimer = 0.14;
      this.shakeMag = 7;
      this.spawnLabel(snapX + dir * 0.06, b.y - 0.04, '⚡ SPIN SMASH!', '#facc15', 1.1);
    } else if (this.rally >= 5 && this.rally % 5 === 0) {
      this.spawnLabel(0.5, 0.22, `🔥 RALLY ×${this.rally}!`, '#fde047', 1.25);
    }

    this.onScoreChanged?.();
  }

  private stepVolleyPhysics(dt: number, players: [TrackedPlayer, TrackedPlayer]): void {
    const b = this.ball;
    const r = 0.026; // Slightly larger, easier-to-swat glowing volley orb
    const floorY = 0.935;
    const ceilingY = 0.1;
    const netX = 0.5;
    const netTopY = 0.58;
    const netHalfW = 0.01;

    // Gentle arcade volleyball gravity for fun hang-time!
    const gravity = 0.78;
    b.vy += gravity * dt;
    b.x += b.vx * dt;
    b.y += b.vy * dt;

    // Side & ceiling walls
    if (b.x - r < 0.02) {
      b.x = 0.02 + r;
      b.vx = Math.abs(b.vx) * 0.9;
      this.sfx.playWallBounce();
    } else if (b.x + r > 0.98) {
      b.x = 0.98 - r;
      b.vx = -Math.abs(b.vx) * 0.9;
      this.sfx.playWallBounce();
    }
    if (b.y - r < ceilingY) {
      b.y = ceilingY + r;
      b.vy = Math.abs(b.vy) * 0.85;
      this.sfx.playWallBounce();
    }

    // Center Neon Net collision
    if (b.y + r > netTopY) {
      // Top cap of net
      const distTop = Math.hypot(b.x - netX, b.y - netTopY);
      if (distTop < r + netHalfW) {
        const nx = (b.x - netX) / Math.max(0.0001, distTop);
        const ny = (b.y - netTopY) / Math.max(0.0001, distTop);
        b.x = netX + nx * (r + netHalfW + 0.002);
        b.y = netTopY + ny * (r + netHalfW + 0.002);
        const dot = b.vx * nx + b.vy * ny;
        if (dot < 0) {
          b.vx = (b.vx - 2 * dot * nx) * 0.82;
          b.vy = (b.vy - 2 * dot * ny) * 0.82;
          this.sfx.playWallBounce();
          this.spawnSparks(netX, netTopY, '#a855f7', 10);
        }
      } else if (Math.abs(b.x - netX) < r + netHalfW && b.y > netTopY) {
        const pushDir = b.x < netX ? -1 : 1;
        b.x = netX + pushDir * (r + netHalfW + 0.002);
        b.vx = pushDir * Math.abs(b.vx) * 0.82;
        this.sfx.playWallBounce();
        this.spawnSparks(netX, b.y, '#a855f7', 10);
      }
    }

    // Collide ball against Player 1 & Player 2 body bumpers AND active hand swatters!
    if (this.touchCooldown <= 0) {
      for (const side of [0, 1] as const) {
        const isBot = side === 1 && this.playerCount === 1;
        const bx = isBot ? this.botVolleyX : players[side].volleyX;
        const by = isBot ? this.botVolleyY : players[side].volleyY;
        const bvx = isBot ? this.botVolleyVx : players[side].volleyVx;
        const bvy = isBot ? this.botVolleyVy : players[side].volleyVy;

        // Check hand swatters first (fast hand swipe = SUPER SMASH!)
        let hit = false;
        if (!isBot) {
          for (const h of players[side].hands) {
            if (!h.active) continue;
            if (this.collideCircleVolley(side, h.x, h.y, h.vx, h.vy, 0.044, r, true)) {
              hit = true;
              break;
            }
          }
        }
        // Check glowing head/torso dome bumper
        if (!hit) {
          this.collideCircleVolley(side, bx, by, bvx, bvy, 0.062, r, false);
        }
      }
    }

    // Floor hit => Point to the opposite side!
    if (b.y + r >= floorY) {
      b.y = floorY - r;
      const scorer: 0 | 1 = b.x < netX ? 1 : 0;
      this.spawnSparks(b.x, floorY, scorer === 0 ? '#22d3ee' : '#f472b6', 28);
      this.awardPoint(scorer);
    }
  }

  private collideCircleVolley(
    side: 0 | 1,
    cx: number,
    cy: number,
    cvx: number,
    cvy: number,
    bumperR: number,
    ballR: number,
    isHandSwatter: boolean
  ): boolean {
    const b = this.ball;
    const dx = b.x - cx;
    const dy = b.y - cy;
    const dist = Math.hypot(dx, dy);
    const minDist = bumperR + ballR;
    if (dist >= minDist) return false;

    const nx = dx / Math.max(0.0001, dist);
    const ny = dy / Math.max(0.0001, dist);
    b.x = cx + nx * (minDist + 0.004);
    b.y = cy + ny * (minDist + 0.004);

    // Assist sending the ball cleanly up & over the net toward the opponent's court!
    const towardOpp = side === 0 ? 1 : -1;
    const swipeSpeed = Math.hypot(cvx, cvy);
    const isSmash = isHandSwatter && swipeSpeed > 0.65;

    const launchX = towardOpp * (0.34 + Math.min(0.28, swipeSpeed * 0.25)) + nx * 0.18 + clamp(cvx * 0.35, -0.25, 0.25);
    const launchY = -Math.max(0.56, Math.min(0.84, 0.64 + Math.max(0, -cvy) * 0.25));

    b.vx = clamp(launchX, -0.78, 0.78);
    b.vy = isSmash ? launchY * 1.08 : launchY;
    b.isSmash = isSmash;

    if (this.lastBallTouchSide !== side) {
      this.rally += 1;
      this.bestRally = Math.max(this.bestRally, this.rally);
      this.lastBallTouchSide = side;
    }

    this.touchCooldown = 0.08;
    this.hitFlash[side] = 1;
    this.sfx.playPaddleHit(this.rally, isSmash);
    this.spawnSparks(b.x, b.y, isSmash ? '#facc15' : side === 0 ? '#22d3ee' : '#f472b6', isSmash ? 24 : 14);

    if (isSmash) {
      this.smashes += 1;
      this.hitStopTimer = 0.03;
      this.shakeTimer = 0.14;
      this.shakeMag = 8;
      this.spawnLabel(b.x, b.y - 0.05, '💥 SUPER SMASH!', '#facc15', 1.18);
    }

    this.onScoreChanged?.();
    return true;
  }

  private awardPoint(scorer: 0 | 1): void {
    this.scores[scorer] += 1;
    this.shakeTimer = 0.22;
    this.shakeMag = 10;

    const col = scorer === 0 ? '#22d3ee' : '#f472b6';
    const name =
      scorer === 0
        ? 'P1 SCORES!'
        : this.playerCount === 1
          ? 'BOT SCORES!'
          : 'P2 SCORES!';
    this.spawnLabel(0.5, 0.44, name, col, 1.45);
    this.onScoreChanged?.();

    if (this.scores[scorer] >= WIN_SCORE) {
      this.active = false;
      this.sfx.playVictory();
      this.onMatchFinished?.({
        winner: scorer,
        scores: [this.scores[0], this.scores[1]],
        bestRally: this.bestRally,
        smashes: this.smashes,
      });
    } else {
      this.sfx.playScore(scorer === 0);
      this.resetServe(scorer === 0 ? 1 : -1);
    }
  }

  private spawnSparks(x: number, y: number, color: string, count: number): void {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 0.12 + Math.random() * 0.48;
      this.particles.push({
        x,
        y,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd,
        life: 0.28 + Math.random() * 0.28,
        maxLife: 0.56,
        color,
        size: 2 + Math.random() * 3.5,
      });
    }
  }

  private spawnLabel(x: number, y: number, text: string, color: string, scale = 1): void {
    this.labels.push({
      x,
      y,
      text,
      color,
      life: 0.95,
      maxLife: 0.95,
      scale,
    });
  }

  public render(players: [TrackedPlayer, TrackedPlayer]): void {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;

    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    // Subtle screen shake on smashes & goals
    if (this.shakeTimer > 0) {
      const s = this.shakeMag * (this.shakeTimer / 0.22);
      ctx.translate((Math.random() - 0.5) * s, (Math.random() - 0.5) * s);
    }

    // 1. Deep synthwave cyber background
    const bgGrad = ctx.createRadialGradient(w * 0.5, h * 0.45, 40, w * 0.5, h * 0.5, Math.max(w, h) * 0.78);
    bgGrad.addColorStop(0, '#0c132d');
    bgGrad.addColorStop(0.55, '#070a1a');
    bgGrad.addColorStop(1, '#03050d');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    // Subtle moving perspective/arcade grid
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.065)';
    ctx.lineWidth = 1;
    const cell = 64;
    for (let x = (this.gridScroll % cell) - cell; x < w; x += cell) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let y = (this.gridScroll % cell) - cell; y < h; y += cell) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    // Soft left/right team aura glow
    const p1Aura = ctx.createLinearGradient(0, 0, w * 0.35, 0);
    p1Aura.addColorStop(0, `rgba(34, 211, 238, ${0.1 + this.hitFlash[0] * 0.14})`);
    p1Aura.addColorStop(1, 'rgba(34, 211, 238, 0)');
    ctx.fillStyle = p1Aura;
    ctx.fillRect(0, 0, w * 0.35, h);

    const p2Aura = ctx.createLinearGradient(w, 0, w * 0.65, 0);
    p2Aura.addColorStop(0, `rgba(244, 114, 182, ${0.1 + this.hitFlash[1] * 0.14})`);
    p2Aura.addColorStop(1, 'rgba(244, 114, 182, 0)');
    ctx.fillStyle = p2Aura;
    ctx.fillRect(w * 0.65, 0, w * 0.35, h);

    // 2. Mode-specific Court & Actors
    if (this.mode === 'duel') {
      this.renderDuelCourt(ctx, w, h, players);
    } else {
      this.renderVolleyCourt(ctx, w, h, players);
    }

    // 3. Ball Comet Trail & Glowing Core
    this.renderBall(ctx, w, h);

    // 4. Particles
    for (const p of this.particles) {
      const alpha = clamp(p.life / p.maxLife, 0, 1);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      ctx.shadowColor = p.color;
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.arc(p.x * w, p.y * h, p.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 0;

    // 5. Floating Arcade Labels
    for (const l of this.labels) {
      const alpha = clamp(l.life / l.maxLife, 0, 1);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = `900 ${Math.round(28 * l.scale)}px Inter, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillStyle = l.color;
      ctx.shadowColor = l.color;
      ctx.shadowBlur = 18;
      ctx.fillText(l.text, l.x * w, l.y * h);
      ctx.restore();
    }

    // 6. Serve Countdown indicator
    if (this.active && this.serveTimer > 0) {
      ctx.save();
      ctx.font = '900 22px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#e2e8f0';
      ctx.shadowColor = '#22d3ee';
      ctx.shadowBlur = 16;
      const msg = this.mode === 'duel' ? 'READY...' : this.serveDir > 0 ? 'P1 SERVE!' : 'P2 SERVE!';
      ctx.fillText(msg, w * 0.5, h * 0.36);
      ctx.restore();
    }

    ctx.restore();
  }

  private renderDuelCourt(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    players: [TrackedPlayer, TrackedPlayer]
  ): void {
    const topY = h * 0.095;
    const botY = h * 0.955;

    // Top & bottom neon rails
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
    ctx.lineWidth = 3;
    ctx.shadowColor = '#38bdf8';
    ctx.shadowBlur = 14;
    ctx.beginPath();
    ctx.moveTo(w * 0.03, topY);
    ctx.lineTo(w * 0.97, topY);
    ctx.moveTo(w * 0.03, botY);
    ctx.lineTo(w * 0.97, botY);
    ctx.stroke();

    // Dashed center line + circle
    ctx.shadowBlur = 0;
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
    ctx.lineWidth = 3;
    ctx.setLineDash([12, 14]);
    ctx.beginPath();
    ctx.moveTo(w * 0.5, topY + 8);
    ctx.lineTo(w * 0.5, botY - 8);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.beginPath();
    ctx.arc(w * 0.5, (topY + botY) * 0.5, Math.min(w, h) * 0.09, 0, Math.PI * 2);
    ctx.stroke();

    // Render Neon Paddles
    const padHalfH = h * 0.115;
    const padW = Math.max(16, w * 0.018);

    const p1 = this.getEffectivePaddle(0, players);
    const p2 = this.getEffectivePaddle(1, players);

    this.drawNeonPaddle(ctx, w * 0.065, p1.y * h, padW, padHalfH * 2, '#22d3ee', this.hitFlash[0]);
    this.drawNeonPaddle(ctx, w * 0.935, p2.y * h, padW, padHalfH * 2, '#f472b6', this.hitFlash[1]);
  }

  private drawNeonPaddle(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    width: number,
    height: number,
    color: string,
    flash: number
  ): void {
    ctx.save();
    ctx.shadowColor = color;
    ctx.shadowBlur = 22 + flash * 22;
    ctx.fillStyle = flash > 0.3 ? '#ffffff' : color;
    const x = cx - width * 0.5;
    const y = cy - height * 0.5;
    const r = width * 0.45;
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, r);
    ctx.fill();

    // Bright white core stripe
    ctx.shadowBlur = 0;
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.beginPath();
    ctx.roundRect(cx - width * 0.16, y + 8, width * 0.32, height - 16, 4);
    ctx.fill();
    ctx.restore();
  }

  private renderVolleyCourt(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    players: [TrackedPlayer, TrackedPlayer]
  ): void {
    const floorY = h * 0.935;
    const netX = w * 0.5;
    const netTopY = h * 0.58;

    // Neon court floor split (Cyan left court / Magenta right court)
    ctx.save();
    ctx.lineWidth = 4;
    ctx.shadowColor = '#22d3ee';
    ctx.shadowBlur = 16;
    ctx.strokeStyle = '#22d3ee';
    ctx.beginPath();
    ctx.moveTo(w * 0.02, floorY);
    ctx.lineTo(netX - 6, floorY);
    ctx.stroke();

    ctx.shadowColor = '#f472b6';
    ctx.strokeStyle = '#f472b6';
    ctx.beginPath();
    ctx.moveTo(netX + 6, floorY);
    ctx.lineTo(w * 0.98, floorY);
    ctx.stroke();

    // Glowing electric center net
    ctx.shadowColor = '#a855f7';
    ctx.shadowBlur = 20;
    ctx.strokeStyle = '#c084fc';
    ctx.lineWidth = 8;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(netX, netTopY);
    ctx.lineTo(netX, floorY);
    ctx.stroke();

    // Net top orb
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(netX, netTopY, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Faint vertical zone guide above the net
    ctx.save();
    ctx.strokeStyle = 'rgba(192, 132, 252, 0.16)';
    ctx.setLineDash([6, 10]);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(netX, h * 0.1);
    ctx.lineTo(netX, netTopY - 12);
    ctx.stroke();
    ctx.restore();

    // Draw Player 1 & Player 2 neon dome avatars + glowing hand swatters!
    for (const side of [0, 1] as const) {
      const isBot = side === 1 && this.playerCount === 1;
      const color = side === 0 ? '#22d3ee' : '#f472b6';
      const bx = (isBot ? this.botVolleyX : players[side].volleyX) * w;
      const by = (isBot ? this.botVolleyY : players[side].volleyY) * h;
      const radius = Math.min(w, h) * 0.056;

      ctx.save();
      ctx.shadowColor = color;
      ctx.shadowBlur = 22 + this.hitFlash[side] * 22;

      // Glowing body dome
      const grad = ctx.createRadialGradient(bx, by - radius * 0.3, 4, bx, by, radius);
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.35, color);
      grad.addColorStop(1, 'rgba(15, 23, 42, 0.85)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(bx, by, radius, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // Label inside dome
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#050712';
      ctx.font = '900 14px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(side === 0 ? 'P1' : isBot ? 'BOT' : 'P2', bx, by + 1);

      // Draw active hand swatter orbs (connected by neon energy tethers!)
      if (!isBot) {
        for (const hand of players[side].hands) {
          if (!hand.active) continue;
          const hx = hand.x * w;
          const hy = hand.y * h;
          const hr = Math.min(w, h) * 0.032;

          ctx.strokeStyle = `${color}88`;
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.lineTo(hx, hy);
          ctx.stroke();

          ctx.shadowColor = '#facc15';
          ctx.shadowBlur = 16;
          ctx.fillStyle = '#fde047';
          ctx.beginPath();
          ctx.arc(hx, hy, hr, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 2;
          ctx.stroke();
        }
      }

      ctx.restore();
    }
  }

  private renderBall(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    const b = this.ball;
    const baseR = Math.min(w, h) * (this.mode === 'duel' ? 0.017 : 0.026);
    const trailCol = b.isSmash ? '#facc15' : this.rally >= 6 ? '#fb923c' : '#38bdf8';

    // Comet trail
    for (let i = 0; i < this.ballTrail.length; i++) {
      const pt = this.ballTrail[i];
      const t = (i + 1) / this.ballTrail.length;
      ctx.save();
      ctx.globalAlpha = t * 0.48;
      ctx.fillStyle = trailCol;
      ctx.beginPath();
      ctx.arc(pt.x * w, pt.y * h, baseR * t * 0.92, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Core orb
    ctx.save();
    ctx.shadowColor = b.isSmash ? '#facc15' : '#ffffff';
    ctx.shadowBlur = b.isSmash ? 30 : 20;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(b.x * w, b.y * h, baseR, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = trailCol;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.restore();
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}
