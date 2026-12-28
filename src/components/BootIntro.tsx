import { useEffect, useMemo, useRef, useState } from 'react';
import { getAndroidBridge } from '../orbit/ocr';

interface BootIntroProps {
  isOnline: boolean;
  cloudBoostEnabled: boolean;
  localEndpointUrl: string;
  exiting: boolean;
  onBeginExit: () => void;
  onComplete: () => void;
}

function withRaceCap<T>(promise: Promise<T>, capMs: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallback);
      }
    }, capMs);

    promise
      .then((value) => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          resolve(value);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          resolve(fallback);
        }
      });
  });
}

// Precompute deterministic wireframe node-net sphere vertices + edges
function buildNodeTreeSphere() {
  const nodes: Array<{ x: number; y: number; r: number; accent: boolean }> = [];
  const rings = [
    { lat: -0.68, count: 5 },
    { lat: -0.25, count: 8 },
    { lat: 0.25, count: 8 },
    { lat: 0.68, count: 5 },
  ];
  const radius = 58;
  const cx = 140;
  const cy = 140;

  rings.forEach((ring, rIdx) => {
    const ry = ring.lat * radius;
    const rx = Math.sqrt(Math.max(0, 1 - ring.lat * ring.lat)) * radius;
    for (let i = 0; i < ring.count; i += 1) {
      const angle = (i / ring.count) * Math.PI * 2 + rIdx * 0.4;
      const x = cx + Math.cos(angle) * rx;
      const y = cy + ry + Math.sin(angle) * rx * 0.26;
      nodes.push({
        x: Math.round(x * 10) / 10,
        y: Math.round(y * 10) / 10,
        r: (i + rIdx) % 3 === 0 ? 2.1 : 1.4,
        accent: (i + rIdx) % 4 === 0,
      });
    }
  });

  const edges: Array<[number, number]> = [];
  const maxDistSq = 46 * 46;
  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const dx = nodes[i].x - nodes[j].x;
      const dy = nodes[i].y - nodes[j].y;
      if (dx * dx + dy * dy <= maxDistSq) {
        edges.push([i, j]);
      }
    }
  }

  return { nodes, edges };
}

/**
 * Root-level J.A.R.V.I.S. launch intro overlay (fixed inset-0 z-50).
 * Runs after mount (~1.6s total) on every fresh launch or manual replay,
 * supports tap-to-skip anywhere, and transitions out with scale(1.08) + fade
 * while the main chat shell eases in underneath.
 */
export function BootIntro({
  isOnline,
  cloudBoostEnabled,
  localEndpointUrl,
  exiting,
  onBeginExit,
  onComplete,
}: BootIntroProps) {
  const [statusLine, setStatusLine] = useState('Initializing core...');
  const exitedRef = useRef(false);
  const onBeginExitRef = useRef(onBeginExit);
  const onCompleteRef = useRef(onComplete);
  const stageTimerRef = useRef<number | null>(null);
  const endTimerRef = useRef<number | null>(null);
  const exitCompleteTimerRef = useRef<number | null>(null);

  const sphere = useMemo(() => buildNodeTreeSphere(), []);

  useEffect(() => {
    onBeginExitRef.current = onBeginExit;
    onCompleteRef.current = onComplete;
  });

  const triggerExit = () => {
    if (exitedRef.current) return;
    exitedRef.current = true;
    if (stageTimerRef.current) window.clearTimeout(stageTimerRef.current);
    if (endTimerRef.current) window.clearTimeout(endTimerRef.current);
    onBeginExitRef.current();
    exitCompleteTimerRef.current = window.setTimeout(() => {
      onCompleteRef.current();
    }, 410);
  };

  useEffect(() => {
    let cancelled = false;
    exitedRef.current = false;
    setStatusLine('Initializing core...');

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        triggerExit();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    // Run real readiness checks silently in background during the ~1.6s boot sequence
    const bridge = getAndroidBridge();
    const localPromise = bridge?.generateLocal
      ? Promise.resolve(true)
      : withRaceCap(
          fetch('/api/orbit/local-probe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ endpointUrl: localEndpointUrl }),
          })
            .then(async (r) => {
              const json = (await r.json()) as { reachable?: boolean };
              return Boolean(json.reachable);
            })
            .catch(() => false),
          600,
          false
        );

    const cloudPromise =
      isOnline && cloudBoostEnabled
        ? withRaceCap(
            fetch('/api/orbit/health')
              .then(async (r) => {
                const json = (await r.json()) as { ok?: boolean; cloudConfigured?: boolean };
                return Boolean(json.ok && json.cloudConfigured);
              })
              .catch(() => false),
            650,
            false
          )
        : Promise.resolve(false);

    // Stage 2: Checking brain (~520ms)
    stageTimerRef.current = window.setTimeout(async () => {
      if (cancelled || exitedRef.current) return;
      setStatusLine('Checking brain...');

      const [localOk, cloudOk] = await Promise.all([localPromise, cloudPromise]);
      if (cancelled || exitedRef.current) return;

      const finalStatus = isOnline
        ? cloudOk || !localOk
          ? 'Online'
          : 'Online'
        : localOk
          ? 'Offline ready'
          : 'Offline ready';

      // Stage 3: Online (~1120ms)
      window.setTimeout(() => {
        if (cancelled || exitedRef.current) return;
        setStatusLine(finalStatus);
      }, 480);
    }, 520);

    // Target ~1.6s total intro duration before smooth 400ms scale-up exit
    endTimerRef.current = window.setTimeout(() => {
      if (!cancelled) {
        triggerExit();
      }
    }, 1600);

    return () => {
      cancelled = true;
      window.removeEventListener('keydown', onKeyDown);
      if (stageTimerRef.current) window.clearTimeout(stageTimerRef.current);
      if (endTimerRef.current) window.clearTimeout(endTimerRef.current);
      if (exitCompleteTimerRef.current) window.clearTimeout(exitCompleteTimerRef.current);
    };
  }, [isOnline, cloudBoostEnabled, localEndpointUrl]);

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label="Skip O.R.B.I.T. launch intro"
      data-testid="boot-intro-overlay"
      onClick={triggerExit}
      style={{
        transition: 'opacity 400ms cubic-bezier(0.16, 1, 0.3, 1), transform 400ms cubic-bezier(0.16, 1, 0.3, 1)',
        opacity: exiting ? 0 : 1,
        transform: exiting ? 'scale(1.08)' : 'scale(1)',
      }}
      className={`fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#040811] select-none cursor-pointer px-4 ${
        exiting ? 'pointer-events-none' : ''
      }`}
    >
      {/* Subtle radial core ambient glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(circle at 50% 48%, rgba(56, 189, 248, 0.14) 0%, rgba(34, 211, 238, 0.04) 26%, rgba(4, 8, 17, 0) 58%)',
        }}
      />

      {/* Scaling Core: Orbiting Node-Net Sphere (0.85 -> 1.0) + Concentric Cyan Reticle Rings */}
      <div className="relative flex items-center justify-center w-56 h-56 sm:w-72 sm:h-72 orbit-boot-sphere-in">
        <svg
          viewBox="0 0 280 280"
          fill="none"
          aria-hidden="true"
          className="absolute inset-0 w-full h-full text-sky-400"
        >
          {/* Node-tree lattice sphere */}
          <g className="orbit-boot-node-spin">
            {sphere.edges.map(([a, b], idx) => (
              <line
                key={`e-${idx}`}
                x1={sphere.nodes[a].x}
                y1={sphere.nodes[a].y}
                x2={sphere.nodes[b].x}
                y2={sphere.nodes[b].y}
                stroke="#38bdf8"
                strokeOpacity="0.22"
                strokeWidth="0.75"
              />
            ))}
            {sphere.nodes.map((node, idx) => (
              <circle
                key={`n-${idx}`}
                cx={node.x}
                cy={node.y}
                r={node.r}
                fill={node.accent ? '#22d3ee' : '#38bdf8'}
                fillOpacity={node.accent ? '0.85' : '0.52'}
              />
            ))}
          </g>

          {/* Tilted orbital ellipses */}
          <ellipse
            cx="140"
            cy="140"
            rx="84"
            ry="28"
            stroke="#22d3ee"
            strokeOpacity="0.35"
            strokeWidth="0.9"
            transform="rotate(-24 140 140)"
          />
          <ellipse
            cx="140"
            cy="140"
            rx="92"
            ry="32"
            stroke="#38bdf8"
            strokeOpacity="0.26"
            strokeWidth="0.8"
            strokeDasharray="4 7"
            transform="rotate(28 140 140)"
          />

          {/* Concentric cyan/electric-blue rings rotating & locking in */}
          <circle
            cx="140"
            cy="140"
            r="124"
            stroke="#38bdf8"
            strokeWidth="1.15"
            strokeOpacity="0.52"
            strokeDasharray="48 16 14 16"
            className="orbit-boot-ring-cw"
          />
          <circle
            cx="140"
            cy="140"
            r="98"
            stroke="#22d3ee"
            strokeWidth="1.3"
            strokeOpacity="0.72"
            strokeDasharray="10 12"
            className="orbit-boot-ring-ccw"
          />

          {/* Cardinal calibration ticks */}
          <g stroke="#38bdf8" strokeOpacity="0.6" strokeWidth="1.25" className="orbit-boot-ring-cw">
            <line x1="140" y1="6" x2="140" y2="20" />
            <line x1="140" y1="260" x2="140" y2="274" />
            <line x1="6" y1="140" x2="20" y2="140" />
            <line x1="260" y1="140" x2="274" y2="140" />
          </g>

          {/* Pulsing core halo */}
          <circle
            cx="140"
            cy="140"
            r="58"
            stroke="#38bdf8"
            strokeWidth="0.95"
            strokeOpacity="0.38"
            className="orbit-boot-pulse"
          />
        </svg>

        {/* Wordmark with tight letter-spacing settle */}
        <div className="relative flex flex-col items-center justify-center px-4 py-2 overflow-hidden">
          <div
            aria-hidden="true"
            className="absolute inset-x-0 h-px bg-gradient-to-r from-transparent via-sky-400 to-transparent orbit-boot-scanline"
          />
          <span className="font-display font-bold text-2xl sm:text-[28px] text-[#e6f1fb] pl-[0.28em] orbit-boot-wordmark">
            O.R.B.I.T.
          </span>
        </div>
      </div>

      {/* Single Clean Status Line */}
      <div className="relative z-10 mt-3 text-center">
        <p className="font-mono text-xs tracking-wide text-sky-400 min-h-[1rem]">
          {statusLine}
        </p>
      </div>

      <span className="fixed bottom-[max(1.25rem,env(safe-area-inset-bottom,0px))] text-[11px] tracking-wider uppercase text-slate-400/75">
        Tap to skip
      </span>
    </div>
  );
}
