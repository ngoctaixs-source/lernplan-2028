import React, { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence, useMotionValue, useSpring } from 'framer-motion';
import { X } from 'lucide-react';
import { playTap } from '../lib/sound';

export const SPRING_SNAPPY = { type: 'spring', stiffness: 460, damping: 34, mass: 0.8 };
export const SPRING_SMOOTH = { type: 'spring', stiffness: 320, damping: 30, mass: 0.9 };
export const EASE_OUT_EXPO = [0.16, 1, 0.3, 1];

/**
 * Architectural Dual-Theme Ambient Background
 * Light Mode: Warm Editorial Paper + faint top sheen + subtle dot grid
 * Dark Mode:  Linear/Raycast Obsidian + architectural dot matrix + muted warm copper aura
 */
export function StudioBackground() {
  return (
    <div className="fixed inset-0 pointer-events-none z-0 overflow-hidden" aria-hidden="true">
      {/* Light mode warm radial top highlight */}
      <div
        className="absolute inset-x-0 -top-24 h-[420px] dark:hidden opacity-90"
        style={{
          background:
            'radial-gradient(60% 60% at 50% 0%, rgba(215, 127, 94, 0.075) 0%, rgba(247, 245, 240, 0) 100%)',
        }}
      />
      <div className="absolute inset-x-0 top-0 h-[360px] studio-grid-light dark:hidden" />

      {/* Dark mode Precision Obsidian architectural matrix + muted copper ambient glow */}
      <div
        className="hidden dark:block absolute inset-x-0 -top-32 h-[480px]"
        style={{
          background:
            'radial-gradient(55% 60% at 50% 0%, rgba(217, 115, 80, 0.095) 0%, rgba(9, 9, 11, 0) 100%)',
        }}
      />
      <div className="hidden dark:block absolute inset-x-0 top-0 h-[420px] studio-grid-dark" />
    </div>
  );
}

/**
 * Linear / Raycast Spotlight Card
 * Smooth mouse-tracking radial highlight in dark mode & crisp paper elevation in light mode
 */
export function SpotlightCard({
  children,
  className = '',
  onClick = null,
  interactive = false,
  ...rest
}) {
  const cardRef = useRef(null);
  const [spot, setSpot] = useState({ x: 0, y: 0, active: false });

  const handleMove = (e) => {
    if (!cardRef.current) return;
    const rect = cardRef.current.getBoundingClientRect();
    setSpot({ x: e.clientX - rect.left, y: e.clientY - rect.top, active: true });
  };

  const Component = interactive || onClick ? motion.div : motion.div;

  return (
    <Component
      ref={cardRef}
      onMouseMove={handleMove}
      onMouseLeave={() => setSpot((s) => ({ ...s, active: false }))}
      onClick={
        onClick
          ? (e) => {
              playTap();
              onClick(e);
            }
          : undefined
      }
      whileHover={interactive || onClick ? { y: -2 } : undefined}
      whileTap={interactive || onClick ? { scale: 0.99 } : undefined}
      transition={SPRING_SNAPPY}
      className={`relative overflow-hidden bg-white dark:bg-slate-900/95 border border-slate-200/90 dark:border-slate-800 studio-card ${
        onClick || interactive
          ? 'cursor-pointer hover:border-slate-300 dark:hover:border-slate-700'
          : ''
      } ${className}`}
      {...rest}
    >
      {/* Subtle radial spotlight overlay */}
      <div
        className="pointer-events-none absolute inset-0 transition-opacity duration-300"
        style={{
          opacity: spot.active ? 1 : 0,
          background: `radial-gradient(380px circle at ${spot.x}px ${spot.y}px, rgba(217, 115, 80, 0.085), transparent 65%)`,
        }}
      />
      <div className="relative z-10 h-full">{children}</div>
    </Component>
  );
}

/**
 * Spring-animated Number Ticker (Magic UI style)
 */
export function NumberTicker({ value = 0, className = '' }) {
  const num = Number(value) || 0;
  const mv = useMotionValue(0);
  const spring = useSpring(mv, { stiffness: 120, damping: 22, mass: 0.7 });
  const [display, setDisplay] = useState(num);

  useEffect(() => {
    mv.set(num);
  }, [num, mv]);

  useEffect(() => {
    const unsub = spring.on('change', (latest) => {
      setDisplay(Math.round(latest));
    });
    return () => unsub();
  }, [spring]);

  return <span className={`tabular-nums ${className}`}>{display}</span>;
}

/**
 * Crisp Page Transition Wrapper
 */
export function PageView({ viewKey, children, className = '' }) {
  return (
    <motion.div
      key={viewKey}
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, ease: EASE_OUT_EXPO }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

/**
 * Responsive iOS-style Bottom Sheet (Mobile drag-to-dismiss) + Spring Modal (Desktop)
 */
export function SheetDialog({ open, onClose, title, icon = null, children, maxWidth = 'max-w-2xl' }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          onClick={onClose}
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4"
        >
          <motion.div
            initial={{ y: 40, opacity: 0, scale: 0.98 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: 36, opacity: 0, scale: 0.98 }}
            transition={SPRING_SMOOTH}
            drag="y"
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0.04, bottom: 0.4 }}
            onDragEnd={(_, info) => {
              if (info.offset.y > 90 || info.velocity.y > 420) {
                onClose?.();
              }
            }}
            onClick={(e) => e.stopPropagation()}
            className={`w-full ${maxWidth} bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-2xl border-t sm:border border-slate-200 dark:border-slate-800 max-h-[86vh] flex flex-col shadow-2xl overflow-hidden`}
          >
            {/* Mobile Drag Handle */}
            <div className="sm:hidden pt-2.5 pb-1 flex justify-center cursor-grab active:cursor-grabbing">
              <span className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-700" />
            </div>

            {title && (
              <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  {icon}
                  <span>{title}</span>
                </h3>
                <button
                  type="button"
                  onClick={onClose}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            <div className="p-5 overflow-y-auto space-y-4">{children}</div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
