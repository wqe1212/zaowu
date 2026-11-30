import React, { useEffect, useRef, useState } from 'react';
import { prefersReducedMotion } from '../hooks/usePresence.js';

export default function AnimatedNumber({
  value = 0,
  duration = 240,
  format,
  className = '',
}) {
  const numeric = Number(value);
  const target = Number.isFinite(numeric) ? Math.round(numeric) : 0;

  const [display, setDisplay] = useState(target);
  const currentRef = useRef(target);
  const mountedRef = useRef(false);

  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      currentRef.current = target;
      setDisplay(target);
      return undefined;
    }

    const startVal = currentRef.current;
    if (startVal === target || duration <= 0 || prefersReducedMotion() || typeof requestAnimationFrame !== 'function') {
      currentRef.current = target;
      setDisplay(target);
      return undefined;
    }

    let rafId = 0;
    const startTime = performance.now();

    const step = (now) => {
      const elapsed = now - startTime;
      const t = Math.min(1, elapsed / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const next = Math.round(startVal + (target - startVal) * eased);
      if (next !== currentRef.current) {
        currentRef.current = next;
        setDisplay(next);
      }
      if (t < 1) {
        rafId = requestAnimationFrame(step);
      } else {
        currentRef.current = target;
        setDisplay(target);
      }
    };

    rafId = requestAnimationFrame(step);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [target, duration]);

  const cls = className ? `zw-num ${className}` : 'zw-num';
  return <span className={cls}>{typeof format === 'function' ? format(display) : display}</span>;
}
