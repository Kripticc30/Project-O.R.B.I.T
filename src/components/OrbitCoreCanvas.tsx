import { useEffect, useRef } from 'react';
import type { OrbitSurface, OrbitVoicePhase } from '../orbit/types';
import { getWaveformRouteProfile } from '../orbit/butler';

export type OrbitBootPhase = 'booting' | 'morphing' | 'ready';
export type OrbitCoreActivity = 'idle' | 'routing' | 'thinking';
export type OrbitCoreBrainTone = 'cloud' | 'local';

interface OrbitCoreCanvasProps {
  theme: 'dark' | 'light';
  bootPhase?: OrbitBootPhase;
  surface?: OrbitSurface;
  activity?: OrbitCoreActivity;
  brainTone?: OrbitCoreBrainTone;
  voiceActive?: boolean;
  voiceLevel?: number;
  voicePhase?: OrbitVoicePhase;
  hudActive?: boolean;
  lowEndActive?: boolean;
  lockdownActive?: boolean;
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface AmbientNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  pulsePhase: number;
  size: number;
}

function buildFibonacciSphere(count: number): Vec3[] {
  const pts: Vec3[] = [];
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i += 1) {
    const y = 1 - (i / Math.max(1, count - 1)) * 2;
    const radiusAtY = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = goldenAngle * i;
    pts.push({
      x: Math.cos(theta) * radiusAtY,
      y,
      z: Math.sin(theta) * radiusAtY,
    });
  }
  return pts;
}

function buildSphereEdges(nodes: Vec3[], maxDist: number): Array<[number, number]> {
  const edges: Array<[number, number]> = [];
  const maxDistSq = maxDist * maxDist;
  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const dx = nodes[i].x - nodes[j].x;
      const dy = nodes[i].y - nodes[j].y;
      const dz = nodes[i].z - nodes[j].z;
      if (dx * dx + dy * dy + dz * dz <= maxDistSq) {
        edges.push([i, j]);
      }
    }
  }
  return edges;
}

function rotatePoint(p: Vec3, yaw: number, pitch: number): Vec3 {
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const x1 = p.x * cosY - p.z * sinY;
  const z1 = p.x * sinY + p.z * cosY;

  const cosX = Math.cos(pitch);
  const sinX = Math.sin(pitch);
  const y2 = p.y * cosX - z1 * sinX;
  const z2 = p.y * sinX + z1 * cosX;

  return { x: x1, y: y2, z: z2 };
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Reactive J.A.R.V.I.S.-inspired spherical node-net core, tilted orbital rings,
 * and drifting ambient mesh driven by live O.R.B.I.T. state:
 * - Idle: slow calm orbit
 * - Routing / Thinking: tighter rotation + subtle pulse
 * - Cloud vs. Local: smooth electric-cyan <-> slate/emerald shift
 * - Voice / Mic active: soft ring ripple tied to input level
 * Automatically pauses when hidden and throttles FPS on mobile, battery-saver, or reduced motion.
 */
export function OrbitCoreCanvas({
  theme,
  bootPhase = 'ready',
  surface = 'pc',
  activity = 'idle',
  brainTone = 'cloud',
  voiceActive = false,
  voiceLevel = 0,
  voicePhase = 'off',
  hudActive = false,
  lowEndActive = false,
  lockdownActive = false,
}: OrbitCoreCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const bootPhaseRef = useRef<OrbitBootPhase>(bootPhase);
  const activityRef = useRef<OrbitCoreActivity>(activity);
  const brainToneRef = useRef<OrbitCoreBrainTone>(brainTone);
  const voiceActiveRef = useRef<boolean>(voiceActive);
  const voiceLevelRef = useRef<number>(voiceLevel);
  const voicePhaseRef = useRef<OrbitVoicePhase>(voicePhase);
  const hudActiveRef = useRef<boolean>(hudActive);
  const lockdownRef = useRef<boolean>(lockdownActive);

  useEffect(() => {
    bootPhaseRef.current = bootPhase;
    activityRef.current = activity;
    brainToneRef.current = brainTone;
    voiceActiveRef.current = voiceActive;
    voiceLevelRef.current = Math.max(0, Math.min(1, voiceLevel));
    voicePhaseRef.current = voicePhase;
    hudActiveRef.current = hudActive;
    lockdownRef.current = lockdownActive;
  }, [bootPhase, activity, brainTone, voiceActive, voiceLevel, voicePhase, hudActive, lockdownActive]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let isMobileOrLowPower = false;
    let batterySaverActive = false;
    let targetFrameMs = 33; // ~30 fps desktop

    let globeNodes: Vec3[] = [];
    let globeEdges: Array<[number, number]> = [];
    let ambientNodes: AmbientNode[] = [];

    const updateFrameBudget = () => {
      const saveData = Boolean(
        (navigator as unknown as { connection?: { saveData?: boolean } }).connection?.saveData
      );
      if (batterySaverActive && lowEndActive) {
        targetFrameMs = 125; // ~8 fps stealth low-end battery saver
      } else if (lowEndActive) {
        targetFrameMs = 85; // ~12 fps low-end / Redmi 7A tier
      } else if (batterySaverActive || saveData) {
        targetFrameMs = 75; // ~13 fps battery-saver throttle
      } else if (isMobileOrLowPower) {
        targetFrameMs = 45; // ~22 fps mobile/car
      } else {
        targetFrameMs = 33; // ~30 fps desktop
      }
    };

    const seedScene = () => {
      const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
      isMobileOrLowPower =
        lowEndActive || surface === 'phone' || surface === 'commute' || width < 640 || cores <= 4;
      updateFrameBudget();

      const sphereCount = lowEndActive
        ? 16
        : surface === 'phone' || surface === 'commute'
          ? 24
          : isMobileOrLowPower
            ? 32
            : 52;
      globeNodes = buildFibonacciSphere(sphereCount);
      globeEdges = buildSphereEdges(globeNodes, lowEndActive ? 0.96 : isMobileOrLowPower ? 0.88 : 0.72);

      const ambientCount = lowEndActive
        ? 5
        : surface === 'phone' || surface === 'commute'
          ? 8
          : isMobileOrLowPower
            ? 12
            : 22;
      ambientNodes = Array.from({ length: ambientCount }, (_, idx) => {
        const seed = (idx + 1) * 1.6180339;
        return {
          x: ((seed * 437.5) % 1) * width,
          y: ((seed * 271.8) % 1) * height,
          vx: Math.sin(seed * 9.3) * 0.14,
          vy: Math.cos(seed * 7.1) * 0.11,
          pulsePhase: seed * Math.PI * 2,
          size: 1.1 + (idx % 3) * 0.45,
        };
      });
    };

    // Detect low-battery saver state cleanly when Battery Status API is supported
    let batteryObj: {
      level: number;
      charging: boolean;
      addEventListener?: (e: string, cb: () => void) => void;
      removeEventListener?: (e: string, cb: () => void) => void;
    } | null = null;

    const refreshBattery = () => {
      if (!batteryObj) return;
      batterySaverActive = !batteryObj.charging && batteryObj.level <= 0.2;
      updateFrameBudget();
    };

    const navAny = navigator as unknown as {
      getBattery?: () => Promise<typeof batteryObj>;
    };
    navAny.getBattery?.().then((bat) => {
      if (!bat) return;
      batteryObj = bat;
      refreshBattery();
      bat.addEventListener?.('levelchange', refreshBattery);
      bat.addEventListener?.('chargingchange', refreshBattery);
    }).catch(() => {
      // Ignore unsupported battery API
    });

    const resize = () => {
      dpr = lowEndActive || batterySaverActive ? 1 : Math.min(window.devicePixelRatio || 1, 1.5);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      seedScene();
    };

    resize();

    const isDark = theme === 'dark';
    const cssNodeOpacity =
      typeof window !== 'undefined'
        ? Number.parseFloat(
            getComputedStyle(document.documentElement).getPropertyValue('--node-opacity')
          )
        : NaN;
    const cloudProfile = getWaveformRouteProfile({ brainTone: 'cloud', isDark });
    const localProfile = getWaveformRouteProfile({ brainTone: 'local', isDark });
    const lockdownProfile = getWaveformRouteProfile({
      brainTone: 'cloud',
      isDark,
      lockdownActive: true,
    });
    const cloudCore = cloudProfile.coreRgb;
    const cloudAlt = cloudProfile.altRgb;
    const localCore = localProfile.coreRgb;
    const localAlt = localProfile.altRgb;
    const baseOpacity = Number.isFinite(cssNodeOpacity)
      ? cssNodeOpacity
      : isDark
        ? 0.92
        : 0.42;

    let morphProgress = bootPhaseRef.current === 'booting' ? 0 : 1;
    let brainBlend = brainToneRef.current === 'local' ? 1 : 0; // 0 = cloud cyan, 1 = local emerald/slate
    let activityEnergy = 0; // 0 = idle, 0.65 = routing, 1 = thinking
    let smoothVoice = 0;
    let orbitAngle = 0;
    let prevTimeMs = 0;

    const drawOrbitalRing = (
      cx: number,
      cy: number,
      rx: number,
      ry: number,
      tiltRad: number,
      anglePhase: number,
      alpha: number,
      dashed: boolean,
      coreRgbStr: string,
      altRgbStr: string
    ) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(tiltRad);
      ctx.beginPath();
      if (dashed) {
        ctx.setLineDash([4, 8]);
      }
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(${altRgbStr}, ${alpha * baseOpacity})`;
      ctx.lineWidth = 0.9;
      ctx.stroke();
      ctx.setLineDash([]);

      const bx = Math.cos(anglePhase) * rx;
      const by = Math.sin(anglePhase) * ry;
      ctx.beginPath();
      ctx.arc(bx, by, 2.2, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${coreRgbStr}, ${Math.min(0.65, alpha * 2.2) * baseOpacity})`;
      ctx.fill();
      ctx.restore();
    };

    const drawFrame = (timeMs: number) => {
      const dtSec = prevTimeMs > 0 ? Math.min(0.1, Math.max(0.008, (timeMs - prevTimeMs) * 0.001)) : 0.033;
      prevTimeMs = timeMs;
      const t = timeMs * 0.001;
      ctx.clearRect(0, 0, width, height);

      const currentVoicePhase = voicePhaseRef.current;
      const inHud = hudActiveRef.current;
      const targetMorph = bootPhaseRef.current === 'booting' ? 0 : 1;
      const targetBrain = brainToneRef.current === 'local' ? 1 : 0;
      const isThinking =
        activityRef.current === 'thinking' || currentVoicePhase === 'thinking';
      const isRouting = activityRef.current === 'routing';
      const targetEnergy = isThinking ? 1 : isRouting ? 0.65 : 0;
      const isSpeaking = currentVoicePhase === 'speaking';
      const isListening =
        currentVoicePhase === 'listening' || (voiceActiveRef.current && !isSpeaking);
      const targetVoice = isSpeaking
        ? Math.max(0.28, voiceLevelRef.current)
        : isListening
          ? Math.max(0.22, voiceLevelRef.current)
          : currentVoicePhase === 'standing-by'
            ? 0.14
            : 0;

      if (reducedMotion) {
        morphProgress = 1;
        brainBlend = targetBrain;
        activityEnergy = 0;
        smoothVoice = 0;
      } else {
        morphProgress += (targetMorph - morphProgress) * 0.11;
        brainBlend += (targetBrain - brainBlend) * 0.07;
        activityEnergy += (targetEnergy - activityEnergy) * 0.09;
        smoothVoice += (targetVoice - smoothVoice) * (isSpeaking ? 0.28 : 0.22);
      }

      const isLocked = lockdownRef.current;
      const waveProfile = isLocked
        ? lockdownProfile
        : brainToneRef.current === 'local'
          ? localProfile
          : cloudProfile;
      const cR = isLocked ? lockdownProfile.coreRgb[0] : Math.round(lerp(cloudCore[0], localCore[0], brainBlend));
      const cG = isLocked ? lockdownProfile.coreRgb[1] : Math.round(lerp(cloudCore[1], localCore[1], brainBlend));
      const cB = isLocked ? lockdownProfile.coreRgb[2] : Math.round(lerp(cloudCore[2], localCore[2], brainBlend));
      const aR = isLocked ? lockdownProfile.altRgb[0] : Math.round(lerp(cloudAlt[0], localAlt[0], brainBlend));
      const aG = isLocked ? lockdownProfile.altRgb[1] : Math.round(lerp(cloudAlt[1], localAlt[1], brainBlend));
      const aB = isLocked ? lockdownProfile.altRgb[2] : Math.round(lerp(cloudAlt[2], localAlt[2], brainBlend));
      const coreRgb = `${cR}, ${cG}, ${cB}`;
      const altRgb = `${aR}, ${aG}, ${aB}`;

      orbitAngle += dtSec * (0.14 + activityEnergy * 0.36 + smoothVoice * 0.2) * waveProfile.speedMultiplier;

      const heroBoost = 1 - morphProgress;
      const cx = width * 0.5;
      const cy = height * (inHud ? 0.43 : 0.44 + heroBoost * 0.06);
      const baseRadius = Math.min(width, height) * (inHud ? 0.24 : isMobileOrLowPower ? 0.28 : 0.27);
      const voiceExpand = isLocked
        ? 0
        : isListening
          ? smoothVoice * 0.08
          : isSpeaking
            ? smoothVoice * 0.05
            : 0;
      const pulseScale = isLocked
        ? 1 + Math.sin(t * 1.4) * 0.012
        : 1 +
          Math.sin(t * (isSpeaking ? 6.4 : 4.2) * waveProfile.speedMultiplier) *
            (0.032 * activityEnergy + (isSpeaking ? 0.025 * smoothVoice : 0)) -
          activityEnergy * 0.06 +
          voiceExpand;
      const radius = baseRadius * (1 + heroBoost * 0.18) * pulseScale;
      const hudBoost = inHud ? 1.45 : 1;
      const intensity =
        (1 + heroBoost * 0.9) * (1 + activityEnergy * 0.35 + smoothVoice * 0.32) * hudBoost;

      // Soft ambient core glow behind the sphere
      const glow = ctx.createRadialGradient(cx, cy, radius * 0.08, cx, cy, radius * 1.9);
      glow.addColorStop(0, `rgba(${coreRgb}, ${Math.min(0.28, (isDark ? 0.095 : 0.06) * intensity)})`);
      glow.addColorStop(0.45, `rgba(${altRgb}, ${Math.min(0.14, (isDark ? 0.032 : 0.02) * intensity)})`);
      glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, width, height);

      // Route-reactive waveform rings: Lockdown = flat pulse ring, Cloud = calm cyan, Local = sharper amber/violet
      if (isLocked && !reducedMotion) {
        const pulse = 0.5 + 0.5 * Math.sin(t * 1.5);
        ctx.beginPath();
        ctx.arc(cx, cy, radius * 1.18, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(${coreRgb}, ${0.22 + pulse * 0.24})`;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      } else if (smoothVoice > 0.02 && !reducedMotion && !lowEndActive && !batterySaverActive) {
        if (isSpeaking) {
          for (let hIdx = 0; hIdx < 3; hIdx += 1) {
            const harmonicBase = radius * (1.14 + hIdx * 0.16);
            const harmonicAmp = (4 + smoothVoice * 14) * waveProfile.tension * (1 - hIdx * 0.18);
            const alpha = Math.min(0.55, (0.28 - hIdx * 0.06) * (0.65 + smoothVoice) * baseOpacity);
            ctx.beginPath();
            const steps = 48;
            for (let s = 0; s <= steps; s += 1) {
              const ang = (s / steps) * Math.PI * 2;
              const freq = (brainToneRef.current === 'local' ? 5 : 3) + hIdx;
              const mod =
                Math.sin(ang * freq + t * (4.2 + hIdx * 1.1) * waveProfile.speedMultiplier) *
                  harmonicAmp *
                  0.45 +
                Math.cos(ang * 2 - t * 3.1 * waveProfile.speedMultiplier) * harmonicAmp * 0.35;
              const rr = harmonicBase + mod;
              const px = cx + Math.cos(ang) * rr;
              const py = cy + Math.sin(ang) * rr;
              if (s === 0) ctx.moveTo(px, py);
              else ctx.lineTo(px, py);
            }
            ctx.closePath();
            ctx.strokeStyle = `rgba(${hIdx === 1 ? altRgb : coreRgb}, ${alpha})`;
            ctx.lineWidth = 1.35 + smoothVoice * 1.2;
            ctx.stroke();
          }
        } else {
          for (let rIdx = 0; rIdx < 2; rIdx += 1) {
            const wave = (t * 0.85 * waveProfile.speedMultiplier + rIdx * 0.5) % 1;
            const rippleRadius = radius * (1.06 + wave * (0.55 + smoothVoice * 0.45));
            const rippleAlpha = Math.min(0.45, (1 - wave) * (0.26 * smoothVoice) * baseOpacity * hudBoost);
            ctx.beginPath();
            ctx.arc(cx, cy, rippleRadius, 0, Math.PI * 2);
            ctx.strokeStyle = `rgba(${coreRgb}, ${rippleAlpha})`;
            ctx.lineWidth = 1.25 + smoothVoice * 1.1;
            ctx.stroke();
          }
        }
      }

      // Outer ambient node-tree mesh
      const connectDist = isMobileOrLowPower ? 140 : 185;
      const connectDistSq = connectDist * connectDist;
      for (let i = 0; i < ambientNodes.length; i += 1) {
        const a = ambientNodes[i];
        if (!reducedMotion) {
          a.x += a.vx * (1 + activityEnergy * 0.6);
          a.y += a.vy * (1 + activityEnergy * 0.6);
          if (a.x < -20) a.x = width + 20;
          if (a.x > width + 20) a.x = -20;
          if (a.y < -20) a.y = height + 20;
          if (a.y > height + 20) a.y = -20;
        }

        for (let j = i + 1; j < ambientNodes.length; j += 1) {
          const b = ambientNodes[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const dSq = dx * dx + dy * dy;
          if (dSq < connectDistSq) {
            const fade = 1 - dSq / connectDistSq;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.strokeStyle = `rgba(${coreRgb}, ${fade * 0.085 * baseOpacity})`;
            ctx.lineWidth = 0.7;
            ctx.stroke();
          }
        }

        const pulse = 0.55 + 0.45 * Math.sin(t * 1.4 + a.pulsePhase);
        ctx.beginPath();
        ctx.arc(a.x, a.y, a.size, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${altRgb}, ${0.18 * pulse * baseOpacity})`;
        ctx.fill();
      }

      // Project rotating 3D node-net sphere
      const yaw = orbitAngle;
      const pitch = 0.28 + Math.sin(t * 0.22) * 0.1;
      const fov = 3.1;
      const projected = globeNodes.map((p) => {
        const r = rotatePoint(p, yaw, pitch);
        const scale = fov / (fov + r.z);
        return {
          x: cx + r.x * radius * scale,
          y: cy + r.y * radius * scale,
          z: r.z,
          scale,
        };
      });

      // Sphere lattice filaments
      for (const [i, j] of globeEdges) {
        const a = projected[i];
        const b = projected[j];
        const avgZ = (a.z + b.z) * 0.5;
        const depthAlpha = Math.max(0.03, (1 - (avgZ + 1) * 0.5) * 0.18) * intensity;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.strokeStyle = `rgba(${coreRgb}, ${Math.min(0.65, depthAlpha * baseOpacity)})`;
        ctx.lineWidth = 0.65 + heroBoost * 0.25 + activityEnergy * 0.18;
        ctx.stroke();
      }

      // Sphere vertex dots
      for (let i = 0; i < projected.length; i += 1) {
        const p = projected[i];
        const depth = 1 - (p.z + 1) * 0.5;
        const alpha = Math.min(0.85, (0.08 + depth * 0.28) * baseOpacity * intensity);
        ctx.beginPath();
        ctx.arc(p.x, p.y, 1 + depth * 1.15, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${i % 5 === 0 ? altRgb : coreRgb}, ${alpha})`;
        ctx.fill();
      }

      // Three tilted counter-rotating orbital rings around the core (tighter/faster when active)
      const ringContract = 1 - activityEnergy * 0.08;
      const ringSpeed = 1 + activityEnergy * 1.45 + smoothVoice * 0.7;
      drawOrbitalRing(
        cx,
        cy,
        radius * 1.28 * ringContract,
        radius * 0.42 * ringContract,
        -0.38,
        t * 0.42 * ringSpeed,
        0.2 * intensity,
        false,
        coreRgb,
        altRgb
      );
      drawOrbitalRing(
        cx,
        cy,
        radius * 1.48 * ringContract,
        radius * 0.54 * ringContract,
        0.48,
        -t * 0.29 * ringSpeed + 1.4,
        0.14 * intensity,
        true,
        coreRgb,
        altRgb
      );
      drawOrbitalRing(
        cx,
        cy,
        radius * 1.14 * ringContract,
        radius * 0.92 * ringContract,
        -0.15 + Math.sin(t * 0.1) * 0.08,
        t * 0.18 * ringSpeed + 3.1,
        0.1 * intensity,
        false,
        coreRgb,
        altRgb
      );
    };

    drawFrame(0);

    if (reducedMotion) {
      window.addEventListener('resize', resize);
      return () => {
        window.removeEventListener('resize', resize);
        batteryObj?.removeEventListener?.('levelchange', refreshBattery);
        batteryObj?.removeEventListener?.('chargingchange', refreshBattery);
      };
    }

    let rafId = 0;
    let lastDraw = 0;
    let running = !document.hidden;

    const tick = (now: number) => {
      if (!running) return;
      if (now - lastDraw >= targetFrameMs) {
        lastDraw = now;
        drawFrame(now);
      }
      rafId = window.requestAnimationFrame(tick);
    };

    const handleVisibility = () => {
      if (document.hidden) {
        running = false;
        window.cancelAnimationFrame(rafId);
      } else {
        running = true;
        lastDraw = 0;
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const handleResize = () => {
      resize();
      if (!running) drawFrame(performance.now());
    };

    window.addEventListener('resize', handleResize);
    document.addEventListener('visibilitychange', handleVisibility);
    rafId = window.requestAnimationFrame(tick);

    return () => {
      running = false;
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', handleResize);
      document.removeEventListener('visibilitychange', handleVisibility);
      batteryObj?.removeEventListener?.('levelchange', refreshBattery);
      batteryObj?.removeEventListener?.('chargingchange', refreshBattery);
    };
  }, [theme, surface, lowEndActive]);

  return (
    <canvas
      ref={canvasRef}
      data-testid="orbit-core-canvas"
      data-activity={activity}
      data-brain-tone={brainTone}
      data-voice-active={voiceActive ? 'true' : 'false'}
      data-voice-phase={voicePhase}
      data-hud-active={hudActive ? 'true' : 'false'}
      aria-hidden="true"
      className={`fixed inset-0 pointer-events-none select-none ${hudActive ? 'z-[41]' : 'z-0'}`}
    />
  );
}
