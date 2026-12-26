import {useEffect, useRef} from 'react';

export type OrbState = 'idle' | 'listening' | 'thinking' | 'speaking';

interface AcousticOrbProps {
  state: OrbState;
  amplitude: number; // 0..1
  size?: number;
  dark?: boolean;
}

export function AcousticOrb({state, amplitude, size = 220, dark = false}: AcousticOrbProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ampRef = useRef(amplitude);
  const stateRef = useRef(state);
  const darkRef = useRef(dark);

  ampRef.current = amplitude;
  stateRef.current = state;
  darkRef.current = dark;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    ctx.scale(dpr, dpr);

    let rafId = 0;
    let phase = 0;
    let smoothAmp = 0.08;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const render = () => {
      const currentState = stateRef.current;
      const isDark = darkRef.current;
      const targetAmp =
        currentState === 'listening'
          ? Math.max(0.22, ampRef.current)
          : currentState === 'speaking'
            ? 0.42 + Math.sin(phase * 3.4) * 0.22
            : currentState === 'thinking'
              ? 0.24
              : 0.06;

      smoothAmp += (targetAmp - smoothAmp) * 0.12;
      phase += prefersReduced ? 0.008 : currentState === 'thinking' ? 0.055 : 0.028;

      ctx.clearRect(0, 0, size, size);
      const cx = size / 2;
      const cy = size / 2;
      const baseR = size * 0.29;

      // Subtle concentric reference hairlines
      const ringColor = isDark ? 'rgba(148, 163, 184, 0.14)' : 'rgba(15, 23, 42, 0.07)';
      [baseR * 1.48, baseR * 1.26].forEach((r) => {
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.strokeStyle = ringColor;
        ctx.lineWidth = 1;
        ctx.stroke();
      });

      // Outer harmonic ring
      const points = 96;
      ctx.beginPath();
      for (let i = 0; i <= points; i++) {
        const theta = (i / points) * Math.PI * 2;
        const w1 = Math.sin(theta * 3 + phase * 1.6) * smoothAmp * (size * 0.045);
        const w2 = Math.cos(theta * 5 - phase * 1.1) * smoothAmp * (size * 0.025);
        const r = baseR * (1.06 + smoothAmp * 0.2) + w1 + w2;
        const x = cx + Math.cos(theta) * r;
        const y = cy + Math.sin(theta) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.strokeStyle =
        currentState === 'idle'
          ? isDark
            ? 'rgba(148, 163, 184, 0.35)'
            : 'rgba(100, 116, 139, 0.3)'
          : currentState === 'thinking'
            ? 'rgba(37, 99, 235, 0.48)'
            : 'rgba(37, 99, 235, 0.72)';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Core acoustic sphere
      const coreR = baseR * (0.94 + smoothAmp * 0.12);
      const grad = ctx.createRadialGradient(
        cx - coreR * 0.28,
        cy - coreR * 0.28,
        coreR * 0.1,
        cx,
        cy,
        coreR
      );
      if (currentState === 'idle') {
        if (isDark) {
          grad.addColorStop(0, '#334155');
          grad.addColorStop(1, '#1E293B');
        } else {
          grad.addColorStop(0, '#FFFFFF');
          grad.addColorStop(1, '#E2E8F0');
        }
      } else {
        grad.addColorStop(0, '#60A5FA');
        grad.addColorStop(0.55, '#2563EB');
        grad.addColorStop(1, '#1D4ED8');
      }

      ctx.beginPath();
      ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
      ctx.fillStyle = grad;
      ctx.fill();

      ctx.strokeStyle =
        currentState === 'idle'
          ? isDark
            ? 'rgba(255,255,255,0.12)'
            : 'rgba(15,23,42,0.1)'
          : 'rgba(255,255,255,0.32)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // Crisp inner waveform bars
      const barCount = 5;
      const barGap = size * 0.032;
      const barW = size * 0.014;
      const startX = cx - ((barCount - 1) * barGap) / 2;
      ctx.fillStyle =
        currentState === 'idle'
          ? isDark
            ? 'rgba(241, 245, 249, 0.7)'
            : 'rgba(15, 23, 42, 0.55)'
          : '#FFFFFF';

      for (let i = 0; i < barCount; i++) {
        const centerWeight = 1 - Math.abs(i - 2) * 0.24;
        const barH = Math.max(
          4,
          (size * 0.06 + smoothAmp * size * 0.22) *
            centerWeight *
            (0.75 + 0.25 * Math.sin(phase * 2.5 + i * 1.1))
        );
        const x = startX + i * barGap - barW / 2;
        const y = cy - barH / 2;
        ctx.beginPath();
        ctx.roundRect(x, y, barW, barH, barW / 2);
        ctx.fill();
      }

      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId);
  }, [size]);

  return (
    <canvas
      ref={canvasRef}
      style={{width: size, height: size}}
      className="select-none"
      aria-label={`Voice companion orb (${state})`}
    />
  );
}
